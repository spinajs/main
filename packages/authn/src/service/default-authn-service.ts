import { Autoinject, Container, Injectable, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { AutoinjectNamedService, Config, Configuration } from '@spinajs/configuration';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Log, Logger, Perf } from '@spinajs/log-common';
import { Hooks } from '@spinajs/hooks';
import { withSpan } from '@spinajs/tracing';

import { asciiLower, isNonEmptyString, isPlainObject, isValidDate, uniqueBy } from '@spinajs/util';

import { AuthnListenerFailed } from '../contracts/audit.js';
import type { AuthnEventType } from '../contracts/audit.js';
import type { AuthenticationResult, AuthnContext, AuthnFailure, Credentials, ExternalSubject, IdentityRef, StrategyOutcome } from '../contracts/credentials.js';
import { errorClass, isRef } from '../support/guards.js';
import { throttleIp } from '../support/ip-key.js';
import { IdentityStore } from '../contracts/identity.js';
import { IdentityLinkStore } from '../contracts/link.js';
import { MfaPolicy } from '../contracts/mfa.js';
import { sameRef } from '../contracts/principal.js';
import type { AuthnFacts, Ceiling, Principal } from '../contracts/principal.js';
import { AuthnService, PrincipalFactory } from '../contracts/service.js';
import { SessionIssuer } from '../contracts/session.js';
import type { SessionHandle } from '../contracts/session.js';
import type { Session } from '../contracts/session-state.js';
import type { AuthenticationStrategy, ExternalLinkingSwitches } from '../contracts/strategy.js';
import { AuthnThrottle, identityThrottleKeys, ipv6PrefixOf } from '../contracts/throttle.js';
import type { BackoffParams, ThrottleKey } from '../contracts/throttle.js';
import { AuthnAudit } from '../audit/authn-audit.js';
import type { AuthnEventBody } from '../audit/authn-audit.js';
import { mfaEnrolmentRefusal } from '../flow/mfa-enrolments.js';
import { RECOVERY_STEP } from '../flow/default-mfa-policy.js';
import { MFA_POLICY_SERVICE } from '../flow/select-policy.js';
import { IdentityStatusCheck } from '../identity/identity-status-check.js';
import { StrategyRegistry } from '../registry/strategy-registry.js';
import { canPeek } from '../throttle/peek.js';
import { timedThrottle } from '../throttle/timing.js';
import type { PeekableThrottle } from '../throttle/peek.js';
import { AUTHN_THROTTLE_SERVICE } from '../throttle/select.js';
import { isValidField, mfaResponseField, mfaStepField } from '../schemas/fields.js';
import { AUTHN_ENV_FALLBACK_WARNING, authnEnvFellBack } from './boot/env.js';
import { checkAuthnSecrets } from './boot/secrets.js';
import { clientAddressFindings } from './boot/client-address.js';
import { AUTHENTICATE_SPAN, authenticationAttributes } from './tracing.js';
import { hookCopy, hookRefusalOf, hookView } from '../hooks.js';
import { ACTIVE_ROLE_KEY } from '../impersonation/active-role.js';

type Success = Extract<AuthenticationResult, { status: 'success' }>;
type MfaAbout = { readonly identity: IdentityRef; readonly strategy: string; readonly session?: string };
type Failure = Extract<AuthenticationResult, { status: 'failure' }>;
type Verified = Extract<StrategyOutcome, { ok: true }>;

/** The answer of the first candidate that does not pass the credentials on, or why none gave one. */
type Verification = { readonly s: AuthenticationStrategy; readonly outcome: StrategyOutcome } | { readonly s: AuthenticationStrategy; readonly broken: 'strategy_error' | 'strategy_contract'; readonly data?: Readonly<Record<string, unknown>> } | null;

const NO_PEEK_WARNING = 'DefaultAuthnService: the throttle has no peek(), so token and key requests count before verify and a client with many parallel requests on a valid credential gets throttled';

interface Linking {
  readonly jit: boolean;
  readonly byVerifiedEmail: boolean;
}

interface Found {
  readonly id: IdentityRef | null;
  readonly link?: ExternalSubject;
  readonly provisioned?: boolean;
}

interface Keyed {
  /** What the attempt counts: every candidate's keys. */
  readonly all: readonly ThrottleKey[];
  /** What a success of `s` gives back. */
  of(s: AuthenticationStrategy): readonly ThrottleKey[];
}

const dedupe = (keys: ThrottleKey[]): ThrottleKey[] => uniqueBy(keys, (k) => `${k.kind}\u0000${k.value}`);

/** A strategy may answer these; anything else breaks the contract (D5). */
const STRATEGY_FAILURES: ReadonlySet<string> = new Set<AuthnFailure>(['invalid_credentials', 'unsupported_credentials', 'expired', 'revoked', 'not_linked', 'throttled']);

const KEY_KINDS: ReadonlySet<string> = new Set(['jws-assertion', 'http-signature']);

const sameEmail = (stored: unknown, verified: string): boolean => isNonEmptyString(stored) && asciiLower(stored) === asciiLower(verified);

const fail = (reason: AuthnFailure): Failure => ({ status: 'failure', reason });

/** A ceiling an authn.session.start hook set that a session's ActiveRole cannot hold. */
class UnheldCeiling extends Error {}

/** The ActiveRole that holds `ceiling`: one role, or '' for none. */
function activeRoleOf(ceiling: unknown): string {
  if (isPlainObject(ceiling)) {
    const { roles, ...narrowing } = ceiling;
    if (Array.isArray(roles) && roles.length <= 1 && roles.every(isNonEmptyString) && Object.values(narrowing).every((v) => v === undefined)) return roles[0] ?? '';
  }
  throw new UnheldCeiling();
}

/** A strategy short of capacity names no usable wait: ask for one second. */
const retryAfterOf = (o: { readonly retryAfterSeconds?: number }): number => (Number.isInteger(o.retryAfterSeconds) && o.retryAfterSeconds! > 0 ? o.retryAfterSeconds! : 1);

/** The audit reason and data of an MFA policy that threw: the step names of a refusal over stored enrolments, else the error class. */
const policyRefusal = (err: unknown, otherwise: string): { reason: string; data: Readonly<Record<string, unknown>> } => {
  const refusal = mfaEnrolmentRefusal(err);
  return refusal ? { reason: refusal.reason, data: { steps: [...refusal.steps] } } : { reason: otherwise, data: { error: errorClass(err) } };
};

function checkOutcome(o: unknown): StrategyOutcome | null {
  if (!isPlainObject(o)) return null;
  if (o.ok === false) return isNonEmptyString(o.reason) && STRATEGY_FAILURES.has(o.reason) ? (o as StrategyOutcome) : null;
  if (o.ok !== true || !isNonEmptyString(o.method)) return null;
  const hasIdentity = o.identity !== undefined;
  if (hasIdentity === (o.external !== undefined)) return null;
  if (hasIdentity ? !isRef(o.identity) : !(isPlainObject(o.external) && isNonEmptyString(o.external.provider) && isNonEmptyString(o.external.subject))) return null;
  if (o.delegation !== undefined && !(isPlainObject(o.delegation) && isRef(o.delegation.onBehalfOf) && (o.delegation.mode === 'inherit' || o.delegation.mode === 'intersect'))) return null;
  if ((o.ceiling !== undefined && !isPlainObject(o.ceiling)) || (o.attributes !== undefined && !isPlainObject(o.attributes))) return null;
  if (o.assurance !== undefined && o.assurance !== 'aal1' && o.assurance !== 'aal2') return null;
  if (o.mfaAt !== undefined && !isValidDate(o.mfaAt)) return null;
  if (o.tenant !== undefined && !isNonEmptyString(o.tenant)) return null;
  return o as StrategyOutcome;
}

/** AuthnFacts.external of an external login: the provider, and the IdP session id back-channel logout names. */
const externalFactsOf = (e: ExternalSubject | undefined): { external?: { provider: string; sid?: string } } =>
  e ? { external: { provider: e.provider, ...(isNonEmptyString(e.sid) ? { sid: e.sid } : {}) } } : {};

const mfaAtOf = (s: AuthenticationStrategy, r: Verified): { mfaAt?: Date } => (s.interactive && r.mfaAt ? { mfaAt: r.mfaAt } : {});

const validKeys = (v: unknown): v is readonly ThrottleKey[] => Array.isArray(v) && v.every((k) => isPlainObject(k) && isNonEmptyString(k.kind) && typeof k.value === 'string');

/**
 * The authentication flow of design §22.4. Every failure the caller sees is one of the AuthnFailure values (A02); the
 * real reason, a refused status or a strategy error included, goes to audit only. Credentials, codes, login strings and
 * raw session ids never reach an event: sessions appear by their listed handle.
 *
 * Dispatch (D1): the listed candidates for the credentials are counted once, with the union of their keys, before any
 * verify (per-request candidates only after a failure, K5); an `unsupported_credentials` answer passes the
 * credentials to the next candidate.
 *
 * MFA: the session issuer does not give back the steps a pending session was issued with, so `completeMfa` asks the
 * policy again (D15 for every pending session). The required steps are alternatives: passing any one of them, or a
 * recovery code (D6), elevates the session to aal2.
 *
 * One per container (D11): its dependencies are property decorators resolved in the resolving container, which also
 * gives the configuration. A `SessionIssuer` and the MFA policy (`authn.mfa.policy.service`) are resolved at every boot,
 * also when only per-request strategies are listed. The throttle is `authn.throttle.service`; when that is unset, the
 * only registered throttle, or the only one besides `MemoryAuthnThrottle` (so an app that imports authn-orm gets
 * `DbAuthnThrottle`). Boot fails when the named throttle is not registered rather than falling back to memory, which
 * would throttle each instance of a multi-instance app apart.
 * A throttle class resolves through DI (`MemoryAuthnThrottle` is one root singleton); a throttle registered as a factory
 * is called once per container, so the factory must return a shared instance or the counts split per container.
 *
 * Boot also fails on the secret checks (A24, `checkAuthnSecrets`) and on the `checkConfiguration` of the throttle and the session issuer.
 */
@PerChildInstance()
@Injectable(AuthnService)
export class DefaultAuthnService extends AuthnService {
  @Autoinject(Container)
  protected Container: IContainer;

  @Autoinject(Configuration)
  protected Configuration: Configuration;

  @Autoinject(StrategyRegistry)
  protected Registry: StrategyRegistry;

  @Autoinject(AuthnAudit)
  protected Auditor: AuthnAudit;

  @Autoinject(IdentityStore, { check: true })
  protected Identities: IdentityStore;

  @Autoinject(IdentityStatusCheck)
  protected Status: IdentityStatusCheck;

  @Autoinject(PrincipalFactory, { check: true })
  protected Principals: PrincipalFactory;

  @Autoinject(IdentityLinkStore, { optional: true })
  protected Links: IdentityLinkStore | undefined;

  @Autoinject(SessionIssuer, { check: true })
  protected Sessions: SessionIssuer;

  @AutoinjectNamedService('authn.mfa.policy.service', MfaPolicy, MFA_POLICY_SERVICE)
  protected Policy: MfaPolicy;

  @AutoinjectNamedService('authn.throttle.service', AuthnThrottle, AUTHN_THROTTLE_SERVICE)
  protected Throttle: AuthnThrottle;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  private peeker: PeekableThrottle | undefined;

  @Logger('authn-boot')
  protected Log: Log;

  @Logger('authn-audit')
  protected AuditLog: Log;

  @Config('authn.linking')
  protected Linking!: Linking;

  @Config('authn.login.requireVerifiedAddress')
  protected RequireVerifiedAddress: boolean;

  @Config('authn.throttle.global')
  protected ThrottleGlobal: BackoffParams | null;

  @Config('authn.throttle.ipv6Prefix')
  protected ThrottleIpv6Prefix: unknown;

  @Config('http.throttle.ipv6Prefix')
  protected HttpIpv6Prefix: unknown;

  private get ipv6Prefix(): number {
    return ipv6PrefixOf(this.ThrottleIpv6Prefix, this.HttpIpv6Prefix);
  }

  private get globalGate(): boolean {
    return this.ThrottleGlobal !== null;
  }

  public async resolve(): Promise<void> {
    if (authnEnvFellBack(this.Configuration)) this.warnOnce(AUTHN_ENV_FALLBACK_WARNING);
    for (const f of clientAddressFindings(this.Configuration)) this.warnOnce(f.message);
    await checkAuthnSecrets(this.Configuration, () => this.Policy.steps(), (m) => this.warnOnce(m));
    await this.Throttle.checkConfiguration?.(this.Configuration);
    await this.Sessions.checkConfiguration?.(this.Configuration);
    if (canPeek(this.Throttle)) this.peeker = this.Throttle;
    else if (this.Registry.strategies().some((s) => !s.interactive)) this.warnOnce(NO_PEEK_WARNING);
    await super.resolve();
  }

  // Every child container with the same configuration repeats the boot checks; each warning is logged once per process.
  private warnOnce(message: string): void {
    this.Log.warnOnce(message, message);
  }

  public strategies(): readonly AuthenticationStrategy[] {
    return this.Registry.strategies();
  }

  public authenticate(c: Credentials, ctx: AuthnContext): Promise<AuthenticationResult> {
    const labels = { strategy: 'none' };
    return withSpan(AUTHENTICATE_SPAN, {}, async (span) => {
      const result = await (Perf.measure('authn.authenticate', () => this.login(c, ctx, labels), { labels }) as Promise<AuthenticationResult>);
      if (span.isRecording()) span.setAttributes(authenticationAttributes(result, labels.strategy));
      return result;
    });
  }

  /** `authn.login`; a token or key used on every request runs no action hook (`ctx.purpose: 'request'`). */
  private async login(c: Credentials, ctx: AuthnContext, labels: { strategy: string }): Promise<AuthenticationResult> {
    // Without a hook the action runs as is: no copies for hooks, no runner.
    if (ctx.purpose === 'request' || !this.Hooks.has('authn.login')) return this.authenticateTimed(c, ctx, labels);
    try {
      // Hooks get copies: the action reads the caller's ctx, and the credentials only as a hook may have replaced them.
      return await this.Hooks.run('authn.login', { credentials: hookCopy(c), ctx: hookView(ctx) }, (i) => this.authenticateTimed(i.credentials, ctx, labels), { mutable: ['credentials'] });
    } catch (err) {
      const refused = hookRefusalOf(err, 'authn.login');
      if (!refused) throw err;
      await this.Auditor.publishIn(ctx, { type: 'login', outcome: 'failure', ...refused });
      return fail('invalid_credentials');
    }
  }

  private async authenticateTimed(c: Credentials, ctx: AuthnContext, labels: { strategy: string }): Promise<AuthenticationResult> {
    const candidates = this.Registry.candidates(c);
    if (candidates.length === 0) {
      await this.Auditor.publishIn(ctx, { type: 'login', outcome: 'failure', reason: 'unsupported_credentials' });
      return fail('unsupported_credentials');
    }
    const only = candidates.length === 1 ? { strategy: candidates[0].name } : {};
    labels.strategy = candidates.map((s) => s.name).join(',');

    const keyed = this.keysFor(candidates, c, ctx);
    if ('error' in keyed) {
      await this.Auditor.publishIn(ctx, { type: this.eventOf(keyed.strategy), outcome: 'failure', strategy: keyed.strategy.name, reason: 'strategy_error', data: { error: keyed.error } });
      return fail('invalid_credentials');
    }
    // Per-request credentials count only their failures (K5): counted before verify, the requests a busy client has
    // in flight with a valid token or key would add up to a backoff. A login method keeps A05's count before verify.
    // A parallel burst of failures is then verified in full (PeekableThrottle), which only unguessable credentials allow.
    const failuresOnly = this.peeker !== undefined && candidates.every((s) => !s.interactive);
    const gate = await timedThrottle(() => (failuresOnly ? this.peeker!.peek(keyed.all, 'login', ctx) : this.Throttle.attempt(keyed.all, 'login', ctx)));
    if (!gate.allowed) return this.throttled(ctx, gate.retryAfterSeconds, only);
    const clean = 'clean' in gate && gate.clean === true;

    const result = await this.verified(candidates, keyed, c, ctx, only, clean);
    if (!failuresOnly || result.status === 'success') return result;
    const counted = await timedThrottle(() => this.Throttle.attempt(keyed.all, 'login', ctx));
    return counted.allowed ? result : this.throttled(ctx, counted.retryAfterSeconds, only);
  }

  /** `clean`: the peek found no row a success would lower or clear, so a per-request success skips `succeed`. */
  private async verified(candidates: readonly AuthenticationStrategy[], keyed: Keyed, c: Credentials, ctx: AuthnContext, only: { strategy?: string }, clean: boolean): Promise<AuthenticationResult> {
    const v = await this.verifyWith(candidates, c, ctx);
    if (v === null) {
      await this.Auditor.publishIn(ctx, { type: 'login', outcome: 'failure', reason: 'unsupported_credentials', ...only });
      return fail('unsupported_credentials');
    }
    if ('broken' in v) return this.refuse(ctx, v.s, v.broken, 'invalid_credentials', v.data ? { data: v.data } : {});
    if (!v.outcome.ok) {
      const refused = await this.refuse(ctx, v.s, v.outcome.reason, v.outcome.reason);
      return v.outcome.reason === 'throttled' ? { ...refused, retryAfterSeconds: retryAfterOf(v.outcome) } : refused;
    }
    try {
      return await this.accept(v.s, v.outcome, keyed.of(v.s), ctx, clean);
    } catch (err) {
      // A stopped announcement is the one rejection let through: its session is already revoked.
      if (err instanceof AuthnListenerFailed) throw err;
      // Only a verified credential gets here: a rejection would tell it apart from a wrong one (A02).
      return this.refuse(ctx, v.s, 'store_error', 'invalid_credentials', { data: { error: errorClass(err) } });
    }
  }

  public async completeMfa(pending: SessionHandle, step: string, response: string, ctx: AuthnContext): Promise<AuthenticationResult> {
    const stored = await this.Sessions.restore(pending.id);
    if (!stored || stored.handle.state !== 'pending') {
      await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', reason: 'not_pending' });
      return fail('invalid_credentials');
    }
    const id = stored.identity;
    const about = { identity: id, strategy: stored.facts.strategy, ...(isNonEmptyString(stored.facts.sessionHandle) ? { session: stored.facts.sessionHandle } : {}) };
    const keys = identityThrottleKeys(id, ctx, this.ipv6Prefix);
    const gate = await this.Throttle.attempt(keys, 'mfa', ctx);
    if (!gate.allowed) {
      await this.Auditor.publishIn(ctx, { type: 'throttle.block', outcome: 'failure', reason: 'throttled', ...about });
      return { status: 'failure', reason: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }
    if (await this.malformedMfa(step, response, ctx, about)) return fail('invalid_credentials');
    if (!this.Hooks.has('authn.mfa.verify')) return this.elevatePending(stored, pending.id, step, response, keys, about, ctx);
    try {
      return await this.Hooks.run('authn.mfa.verify', { pending: hookView(pending), step, response, ctx: hookView(ctx) }, () => this.elevatePending(stored, pending.id, step, response, keys, about, ctx), { mutable: [] });
    } catch (err) {
      return this.hookStopped(err, 'authn.mfa.verify', ctx, about);
    }
  }

  /** completeMfa past its throttle: the code, the status read again, the elevation. */
  private async elevatePending(stored: Session, pendingId: string, step: string, response: string, keys: readonly ThrottleKey[], about: MfaAbout, ctx: AuthnContext): Promise<AuthenticationResult> {
    const id = stored.identity;
    let passed: boolean | string;
    try {
      passed = await this.passMfa(id, stored.facts, step, response);
    } catch (err) {
      await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', ...policyRefusal(err, 'step_error'), ...about });
      return fail('invalid_credentials');
    }
    if (passed !== true) {
      await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', reason: passed === false ? 'invalid_code' : passed, ...about });
      return fail('invalid_credentials');
    }
    // An account banned or deleted between the two steps must not get in.
    let refused: string | null;
    try {
      refused = await this.Status.refusal(id);
      if (refused) await this.Sessions.revoke(stored.handle);
    } catch (err) {
      await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', reason: 'store_error', data: { error: errorClass(err) }, ...about });
      return fail('invalid_credentials');
    }
    if (refused) {
      await this.Auditor.publishIn(ctx, { type: 'login', outcome: 'failure', reason: refused, ...about });
      return fail('invalid_credentials');
    }

    let session: SessionHandle;
    let facts: Success['facts'];
    try {
      session = await this.Sessions.elevate({ id: pendingId, state: 'pending' }, { assurance: 'aal2', mfa: [step], mfaAt: ctx.now });
      const now = await this.Sessions.restore(session.id);
      if (!now) throw new InvalidOperation('the elevated session is gone');
      const { authenticatedAt: _at, ...rest } = now.facts;
      facts = rest;
      await this.Throttle.succeed(keys, 'mfa');
    } catch (err) {
      await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', reason: 'session_error', data: { error: errorClass(err) }, ...about });
      return fail('invalid_credentials');
    }
    const done = { identity: id, strategy: facts.strategy, ...(isNonEmptyString(facts.sessionHandle) ? { session: facts.sessionHandle } : {}) };
    const success: Success = { status: 'success', identity: id, facts, session };
    const ended = await this.startSession('mfa', success, ctx, done);
    if (ended) return ended;
    await this.announce(ctx, session, { type: 'mfa.verify', outcome: 'success', ...done }, { type: 'login', outcome: 'success', ...done });
    return success;
  }

  public async reauthenticate(session: SessionHandle, c: Credentials, ctx: AuthnContext): Promise<boolean> {
    const stored = await this.Sessions.restore(session.id);
    if (!stored || stored.handle.state !== 'active') {
      await this.Auditor.publishIn(ctx, { type: 'reauth', outcome: 'failure', reason: 'not_active' });
      return false;
    }
    const id = stored.identity;
    const about = { identity: id, ...(isNonEmptyString(stored.facts.sessionHandle) ? { session: stored.facts.sessionHandle } : {}) };
    // The target's password must not let an impersonator act as the target (M6).
    if (stored.facts.impersonator !== undefined) {
      await this.Auditor.publishIn(ctx, { type: 'reauth', outcome: 'failure', reason: 'impersonation', ...about });
      return false;
    }
    // A login method shows the user is present; a token or key the client holds does not.
    const candidates = this.Registry.candidates(c).filter((s) => s.interactive);
    if (candidates.length === 0) {
      await this.Auditor.publishIn(ctx, { type: 'reauth', outcome: 'failure', reason: 'unsupported_credentials', ...about });
      return false;
    }
    const keys = identityThrottleKeys(id, ctx, this.ipv6Prefix);
    if (!(await this.Throttle.attempt(keys, 'reauth', ctx)).allowed) {
      await this.Auditor.publishIn(ctx, { type: 'throttle.block', outcome: 'failure', reason: 'throttled', ...about });
      return false;
    }
    if (!this.Hooks.has('authn.reauth')) return this.reverify(candidates, c, id, keys, about, ctx);
    try {
      return await this.Hooks.run('authn.reauth', { session: hookView(session), credentials: hookView(c), ctx: hookView(ctx) }, () => this.reverify(candidates, c, id, keys, about, ctx), { mutable: [] });
    } catch (err) {
      const stopped = hookRefusalOf(err, 'authn.reauth');
      if (!stopped) throw err;
      await this.Auditor.publishIn(ctx, { type: 'reauth', outcome: 'failure', ...stopped, ...about });
      return false;
    }
  }

  /** reauthenticate past its throttle: the strategy, then the session's own identity and its status. */
  private async reverify(candidates: readonly AuthenticationStrategy[], c: Credentials, id: IdentityRef, keys: readonly ThrottleKey[], about: { readonly identity: IdentityRef; readonly session?: string }, ctx: AuthnContext): Promise<boolean> {
    const v = await this.verifyWith(candidates, c, ctx);
    const strategy = v ? { strategy: v.s.name } : {};
    let reason: string | null;
    let data: Readonly<Record<string, unknown>> | undefined;
    try {
      if (v === null) reason = 'unsupported_credentials';
      else if ('broken' in v) [reason, data] = [v.broken, v.data];
      else if (!v.outcome.ok) reason = v.outcome.reason;
      else reason = (await this.isSessionIdentity(v.outcome, id)) ? await this.Status.refusal(id) : 'other_identity';
      if (reason === null) await this.Throttle.succeed(keys, 'reauth');
    } catch (err) {
      [reason, data] = ['store_error', { error: errorClass(err) }];
    }
    if (reason !== null) {
      await this.Auditor.publishIn(ctx, { type: 'reauth', outcome: 'failure', reason, ...(data ? { data } : {}), ...strategy, ...about });
      return false;
    }
    await this.Auditor.publishIn(ctx, { type: 'reauth', outcome: 'success', ...strategy, ...about });
    return true;
  }

  public async stepUp(session: SessionHandle, step: string, response: string, ctx: AuthnContext): Promise<AuthenticationResult> {
    const stored = await this.Sessions.restore(session.id);
    if (!stored || stored.handle.state !== 'active') {
      await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', reason: 'not_active' });
      return fail('invalid_credentials');
    }
    const id = stored.identity;
    const about = { identity: id, strategy: stored.facts.strategy, ...(isNonEmptyString(stored.facts.sessionHandle) ? { session: stored.facts.sessionHandle } : {}) };
    // The target's factor must not raise the session an impersonator acts in (M6).
    if (stored.facts.impersonator !== undefined) {
      await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', reason: 'impersonation', ...about });
      return fail('invalid_credentials');
    }
    const keys = identityThrottleKeys(id, ctx, this.ipv6Prefix);
    const gate = await this.Throttle.attempt(keys, 'mfa', ctx);
    if (!gate.allowed) {
      await this.Auditor.publishIn(ctx, { type: 'throttle.block', outcome: 'failure', reason: 'throttled', ...about });
      return { status: 'failure', reason: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }
    if (await this.malformedMfa(step, response, ctx, about)) return fail('invalid_credentials');
    if (!this.Hooks.has('authn.session.stepUp')) return this.reissueStepped(stored, step, response, keys, about, ctx);
    try {
      return await this.Hooks.run('authn.session.stepUp', { session: hookView(session), step, response, ctx: hookView(ctx) }, () => this.reissueStepped(stored, step, response, keys, about, ctx), { mutable: [] });
    } catch (err) {
      return this.hookStopped(err, 'authn.session.stepUp', ctx, about);
    }
  }

  /** stepUp past its throttle: the code, the status read again, the reissue. */
  private async reissueStepped(stored: Session, step: string, response: string, keys: readonly ThrottleKey[], about: MfaAbout, ctx: AuthnContext): Promise<AuthenticationResult> {
    const id = stored.identity;
    let passed: boolean | string;
    try {
      passed = await this.passMfa(id, stored.facts, step, response, true);
    } catch (err) {
      await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', ...policyRefusal(err, 'step_error'), ...about });
      return fail('invalid_credentials');
    }
    if (passed !== true) {
      await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', reason: passed === false ? 'invalid_code' : passed, ...about });
      return fail('invalid_credentials');
    }
    if (await this.statusRefused(ctx, stored.handle, about)) return fail('invalid_credentials');

    let next: SessionHandle;
    let facts: Success['facts'];
    try {
      next = await this.Sessions.reissue(stored.handle, { assurance: 'aal2', mfa: [step], mfaAt: ctx.now });
      const now = await this.Sessions.restore(next.id);
      if (!now) throw new InvalidOperation('the reissued session is gone');
      const { authenticatedAt: _at, ...rest } = now.facts;
      facts = rest;
      await this.Throttle.succeed(keys, 'mfa');
    } catch (err) {
      await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', reason: 'session_error', data: { error: errorClass(err) }, ...about });
      return fail('invalid_credentials');
    }
    const done = { identity: id, strategy: facts.strategy, ...(isNonEmptyString(facts.sessionHandle) ? { session: facts.sessionHandle } : {}) };
    await this.announce(ctx, next, { type: 'mfa.verify', outcome: 'success', ...done }, { type: 'session.rotate', outcome: 'success', reason: 'step_up', ...done });
    return { status: 'success', identity: id, facts, session: next };
  }

  public async principalOf(result: Success): Promise<Principal> {
    if (!isPlainObject(result) || result.status !== 'success' || !isRef(result.identity)) {
      throw new InvalidArgument('principalOf takes a success result');
    }
    let facts: AuthnFacts;
    if (result.session) {
      const stored = await this.Sessions.restore(result.session.id);
      if (!stored || stored.handle.state !== 'active' || !sameRef(stored.identity, result.identity)) {
        throw new InvalidOperation('principalOf: the session of this result is gone or not active');
      }
      facts = stored.facts;
    } else {
      facts = { ...result.facts, authenticatedAt: new Date() };
    }
    const extra: { ceiling?: Ceiling; onBehalfOf?: Principal; delegation?: 'inherit' | 'intersect'; attributes?: Readonly<Record<string, unknown>> } = {};
    if (result.ceiling !== undefined) extra.ceiling = result.ceiling;
    if (result.delegation) {
      extra.onBehalfOf = await this.Principals.principalOf(result.delegation.onBehalfOf, facts, {});
      extra.delegation = result.delegation.mode;
    }
    if (result.attributes !== undefined) extra.attributes = result.attributes;
    return this.Principals.principalOf(result.identity, facts, extra);
  }

  private async verifyWith(candidates: readonly AuthenticationStrategy[], c: Credentials, ctx: AuthnContext): Promise<Verification> {
    for (const s of candidates) {
      let raw: unknown;
      try {
        raw = await s.verify(c, ctx);
      } catch (err) {
        return { s, broken: 'strategy_error', data: { error: errorClass(err) } };
      }
      const checked = checkOutcome(raw);
      if (checked === null) return { s, broken: 'strategy_contract' };
      if (!checked.ok && checked.reason === 'unsupported_credentials') continue;
      return { s, outcome: checked };
    }
    return null;
  }

  private async accept(s: AuthenticationStrategy, r: Verified, keys: readonly ThrottleKey[], ctx: AuthnContext, clean: boolean): Promise<AuthenticationResult> {
    let id: IdentityRef | null = r.identity ?? null;
    let found: Found = { id: null };
    if (!id && r.external) {
      found = await this.linked(s, r.external);
      id = found.id;
    }
    if (!id) return this.refuse(ctx, s, 'not_linked', 'not_linked');
    // A provisioned identity is linked even if refused below, so a retry finds it instead of provisioning again.
    if (found.link && found.provisioned) await this.link(ctx, s, id, found.link);
    // Service and agent identities authenticate per request only (D12).
    if (s.interactive && id.type !== 'user') return this.refuse(ctx, s, 'non_user_session', 'invalid_credentials', { identity: id });
    // A token or key is no login: only a login method is held to authn.login.requireVerifiedAddress.
    const refused = await this.Status.refusal(r.delegation?.onBehalfOf ?? id, { requireVerifiedAddress: s.interactive && this.RequireVerifiedAddress });
    if (refused) return this.refuse(ctx, s, refused, refused === 'unverified_address' ? 'unverified_address' : 'invalid_credentials', { identity: id });
    if (!s.interactive || !this.Hooks.has('authn.login.identified')) return this.admit(s, r, id, found, keys, ctx, clean, r.attributes);
    const identity = id;
    // Before the link by verified email, so a login a hook refuses leaves neither a session nor a new email link.
    const input = { identity: hookView(identity), strategy: s.name, method: r.method, ...(r.external ? { external: hookView(r.external) } : {}), attributes: hookCopy(r.attributes ?? {}), ctx: hookView(ctx) };
    try {
      return await this.Hooks.run('authn.login.identified', input, (i) => this.admitIdentified(s, r, identity, found, keys, ctx, clean, i.attributes), { mutable: ['attributes'] });
    } catch (err) {
      const stopped = hookRefusalOf(err, 'authn.login.identified');
      if (!stopped) throw err;
      return this.refuse(ctx, s, stopped.reason, 'invalid_credentials', { identity, ...(stopped.data ? { data: stopped.data } : {}) });
    }
  }

  /** The attributes a hook replaced must still be a plain object; a strategy's own were checked with its outcome. */
  private async admitIdentified(s: AuthenticationStrategy, r: Verified, id: IdentityRef, found: Found, keys: readonly ThrottleKey[], ctx: AuthnContext, clean: boolean, attributes: unknown): Promise<AuthenticationResult> {
    if (!isPlainObject(attributes)) return this.refuse(ctx, s, 'hook_error', 'invalid_credentials', { identity: id, data: { failure: 'attributes' } });
    // An interactive login answers attributes only when its strategy gave some or a hook added some.
    return this.admit(s, r, id, found, keys, ctx, clean, r.attributes !== undefined || Object.keys(attributes).length > 0 ? attributes : undefined);
  }

  /** The login past its identity and status checks: the email link, then a per-request success, or the MFA policy and the session. */
  private async admit(s: AuthenticationStrategy, r: Verified, id: IdentityRef, found: Found, keys: readonly ThrottleKey[], ctx: AuthnContext, clean: boolean, attributes: Readonly<Record<string, unknown>> | undefined): Promise<AuthenticationResult> {
    if (found.link && !found.provisioned) await this.link(ctx, s, id, found.link);

    const facts = { method: r.method, strategy: s.name, assurance: r.assurance ?? ('aal1' as const), mfa: [] as string[], ...mfaAtOf(s, r), ...externalFactsOf(r.external) };
    const extra = { ...(r.ceiling !== undefined ? { ceiling: r.ceiling } : {}), ...(r.delegation ? { delegation: r.delegation } : {}), ...(attributes !== undefined ? { attributes } : {}) };
    // A token or key is used on every request: its success skips a succeed with nothing to do and waits for no listener.
    if (!s.interactive) {
      if (!clean) await this.Throttle.succeed(keys, 'login');
      this.Auditor.publishDetached(ctx, { type: this.eventOf(s), outcome: 'success', strategy: s.name, identity: id });
      return { status: 'success', identity: id, facts: r.tenant !== undefined ? { ...facts, tenant: r.tenant } : facts, ...extra };
    }

    const sessions = this.Sessions;
    let steps: string[];
    try {
      steps = [...(await this.Policy.required(id, { method: facts.method, strategy: facts.strategy }))];
    } catch (err) {
      const why = policyRefusal(err, 'policy_error');
      return this.refuse(ctx, s, why.reason, 'invalid_credentials', { identity: id, data: why.data });
    }
    // Only now: a login the policy refuses keeps its count, so the backoff cannot tell its right password from a wrong one.
    await this.Throttle.succeed(keys, 'login');
    const issued: AuthnFacts = { ...facts, authenticatedAt: ctx.now };
    if (steps.length > 0) {
      const pending = await sessions.issue(id, issued, { pending: { steps } });
      await this.announce(ctx, pending, { type: 'mfa.challenge', outcome: 'success', strategy: s.name, identity: id, session: await this.handleOf(pending) });
      return { status: 'mfa_required', pending, steps };
    }
    const session = await sessions.issue(id, issued);
    const handle = await this.handleOf(session);
    const success: Success = { status: 'success', identity: id, facts: { ...facts, ...(handle !== undefined ? { sessionHandle: handle } : {}) }, session, ...extra };
    const ended = await this.startSession('login', success, ctx, { identity: id, strategy: s.name, ...(handle !== undefined ? { session: handle } : {}) });
    if (ended) return ended;
    await this.announce(ctx, session, { type: 'login', outcome: 'success', strategy: s.name, identity: id, session: handle }, { type: 'session.issue', outcome: 'success', strategy: s.name, identity: id, session: handle });
    return success;
  }

  /**
   * `authn.session.start` on the active session `result` has just issued; null when it may live on. A ceiling the hooks
   * set is stored as its ActiveRole. A refusal, a failed hook or a ceiling an ActiveRole cannot hold ends the session and
   * answers the failure of a wrong password, audited as `login`; any other error ends it and is rethrown.
   */
  private async startSession(kind: 'login' | 'mfa', result: Success, ctx: AuthnContext, about: MfaAbout): Promise<Failure | null> {
    if (!this.Hooks.has('authn.session.start')) return null;
    const session = result.session!;
    try {
      const principal = await this.principalOf(result);
      await this.Hooks.run('authn.session.start', { kind, session: hookView(session), principal: hookView(principal), ctx: hookView(ctx) }, (i) => this.storeStartCeiling(session, i.ceiling), { mutable: ['ceiling'] });
      return null;
    } catch (err) {
      await this.Sessions.revoke(session);
      const stopped = err instanceof UnheldCeiling ? { reason: 'hook_error', data: { failure: 'ceiling' } } : hookRefusalOf(err, 'authn.session.start');
      if (!stopped) throw err;
      await this.Auditor.publishIn(ctx, { type: 'login', outcome: 'failure', ...stopped, ...about });
      return fail('invalid_credentials');
    }
  }

  private async storeStartCeiling(session: SessionHandle, ceiling: unknown): Promise<Ceiling | undefined> {
    if (ceiling === undefined) return undefined;
    const role = activeRoleOf(ceiling);
    await this.Sessions.set(session, ACTIVE_ROLE_KEY, role);
    return { roles: role === '' ? [] : [role] };
  }

  /** Checked past the throttle, so it counts, and before the action hooks, which never see malformed input. */
  private async malformedMfa(step: string, response: string, ctx: AuthnContext, about: MfaAbout): Promise<boolean> {
    if (isValidField(mfaStepField, step) && isValidField(mfaResponseField, response)) return false;
    await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', reason: 'malformed', ...about });
    return true;
  }

  /** A refused or failed MFA hook answers as a wrong code does; any other error is the caller's. */
  private async hookStopped(err: unknown, action: 'authn.mfa.verify' | 'authn.session.stepUp', ctx: AuthnContext, about: MfaAbout): Promise<Failure> {
    const stopped = hookRefusalOf(err, action);
    if (!stopped) throw err;
    await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', ...stopped, ...about });
    return fail('invalid_credentials');
  }

  /**
   * True: passed; false: a wrong code; a string: why the step cannot be taken (audit reason). The steps the policy
   * requires now are alternatives; `recovery` goes to the first enrolled step that takes recovery codes (D6). The step
   * named as the login's method is the login's own factor, so it is never the second one.
   * `anyEnrolled` (step-up) takes every configured step the identity is enrolled in instead: the login that issued an
   * aal1 session needed no step, so the policy may require none for its method.
   */
  private async passMfa(id: IdentityRef, facts: AuthnFacts, step: string, response: string, anyEnrolled = false): Promise<boolean | string> {
    const required = anyEnrolled ? await this.enrolledSteps(id) : await this.Policy.required(id, { method: facts.method, strategy: facts.strategy });
    if (required.length === 0) return 'no_steps';
    const steps = await this.Policy.steps();
    if (step === RECOVERY_STEP) {
      for (const s of steps.values()) {
        if (typeof s.verifyRecovery === 'function' && (await s.enrolled(id))) return (await s.verifyRecovery(id, response)) === true;
      }
      return 'no_recovery_step';
    }
    if (step === facts.method) return 'same_factor';
    const s = required.includes(step) ? steps.get(step) : undefined;
    if (!s) return 'unknown_step';
    // Under force the required step may be one the identity has not enrolled; the MfaStep contract does not oblige verify to refuse that.
    if (!(await s.enrolled(id))) return 'not_enrolled';
    return (await s.verify(id, response)) === true;
  }

  /** An account banned or deleted since its login must not step up: its session ends. True when refused, audited. */
  private async statusRefused(ctx: AuthnContext, handle: SessionHandle, about: MfaAbout): Promise<boolean> {
    let refused: string | null;
    try {
      refused = await this.Status.refusal(about.identity);
      if (refused) await this.Sessions.revoke(handle);
    } catch (err) {
      await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', reason: 'store_error', data: { error: errorClass(err) }, ...about });
      return true;
    }
    if (refused) await this.Auditor.publishIn(ctx, { type: 'mfa.verify', outcome: 'failure', reason: refused, ...about });
    return refused !== null;
  }

  private async enrolledSteps(id: IdentityRef): Promise<string[]> {
    const enrolled: string[] = [];
    for (const s of (await this.Policy.steps()).values()) if (await s.enrolled(id)) enrolled.push(s.name);
    return enrolled;
  }

  /** A re-authentication proves the session's own identity: a delegation or an unlinked subject does not (A13). */
  private async isSessionIdentity(r: Verified, id: IdentityRef): Promise<boolean> {
    if (r.delegation) return false;
    const verified = r.identity ?? (r.external && this.Links ? (await this.Links.find(r.external.provider, r.external.subject))?.identity : undefined);
    return verified !== undefined && sameRef(verified, id);
  }

  /**
   * A linked identity, or one found by verified email or provisioned (then `link` is the subject to link). Each way past
   * an existing link needs the global switch and the strategy's own switch for the provider (K6).
   */
  private async linked(s: AuthenticationStrategy, external: ExternalSubject): Promise<Found> {
    if (!this.Links) return { id: null };
    const found = await this.Links.find(external.provider, external.subject);
    if (found) return { id: found.identity };
    const global = { jit: this.Linking.jit, byVerifiedEmail: this.Linking.byVerifiedEmail };
    const own = global.jit || global.byVerifiedEmail ? this.linkingOf(s, external) : { jit: false, byVerifiedEmail: false };
    if (global.byVerifiedEmail && own.byVerifiedEmail && external.emailVerified === true && isNonEmptyString(external.email)) {
      // findByLogin also matches login names; only the identity's own stored email may decide.
      const id = await this.Identities.findByLogin(external.email);
      if (id && sameEmail((await this.Identities.display(id))?.email, external.email)) return { id, link: external, provisioned: false };
    }
    if (global.jit && own.jit && typeof this.Identities.provision === 'function') {
      return { id: await this.Identities.provision(external), link: external, provisioned: true };
    }
    return { id: null };
  }

  /** Off when the strategy has no switches, answers anything but booleans, or throws. */
  private linkingOf(s: AuthenticationStrategy, external: ExternalSubject): ExternalLinkingSwitches {
    try {
      const own = s.linkingFor?.(external);
      return { jit: own?.jit === true, byVerifiedEmail: own?.byVerifiedEmail === true };
    } catch {
      return { jit: false, byVerifiedEmail: false };
    }
  }

  private async link(ctx: AuthnContext, s: AuthenticationStrategy, id: IdentityRef, external: ExternalSubject): Promise<void> {
    await this.Links!.link(id, external);
    await this.Auditor.publishIn(ctx, { type: 'identity.link', outcome: 'success', strategy: s.name, identity: id, data: { provider: external.provider } });
  }

  /**
   * Each candidate's keys with `account-ip` = `<account>|<ip>` for its account keys, and the shared ip and global keys.
   * The service builds `account-ip` itself and drops the strategies' own (D8b): the throttle takes every `account-ip`
   * in a success off the ip key, so a value without this ip would clear another ip's failures. The attempt counts
   * the union; `succeed` gets only the answering strategy's keys (D8).
   *
   * The ip in all three keys is the throttleIp form: an IPv6 client holds a whole prefix, so its addresses share one row (L3).
   *
   * A per-request strategy's `account` key is `request:<account>|<ip>` (K6): its credential ids travel in clear (a key
   * id in every signed request), so a credential-wide key would let anyone keep a victim's key or token in backoff.
   * Guessing stays bounded by that key per ip and by the ip key. An interactive strategy's is `login:<account>`, so no
   * login string can name a per-request key.
   */
  private keysFor(candidates: readonly AuthenticationStrategy[], c: Credentials, ctx: AuthnContext): Keyed | { strategy: AuthenticationStrategy; error: string } {
    const own = new Map<AuthenticationStrategy, ThrottleKey[]>();
    const ip = isNonEmptyString(ctx.ip) ? throttleIp(ctx.ip, this.ipv6Prefix) : undefined;
    for (const s of candidates) {
      let given: unknown;
      try {
        given = s.throttleKeys(c, ctx);
      } catch (err) {
        return { strategy: s, error: errorClass(err) };
      }
      if (!validKeys(given)) return { strategy: s, error: 'malformed_throttle_keys' };
      const keys = given.filter((k) => k.kind !== 'account-ip').map((k) => ({ kind: k.kind, value: k.kind === 'account' ? `${s.interactive ? 'login' : 'request'}:${k.value}` : k.value }));
      const accounts = keys.filter((x) => x.kind === 'account');
      if (ip !== undefined) {
        for (const k of accounts) keys.push({ kind: 'account-ip', value: `${k.value}|${ip}` });
      }
      if (!s.interactive) {
        for (const k of accounts) k.value = `${k.value}|${ip ?? ''}`;
      }
      own.set(s, keys);
    }
    const shared: ThrottleKey[] = [...(ip !== undefined ? [{ kind: 'ip', value: ip }] : []), ...(this.globalGate ? [{ kind: 'global', value: 'login' }] : [])];
    return { all: dedupe([...[...own.values()].flat(), ...shared]), of: (s) => dedupe([...(own.get(s) ?? []), ...shared]) };
  }

  private async throttled(ctx: AuthnContext, retryAfterSeconds: number, only: { strategy?: string }): Promise<Failure> {
    await this.Auditor.publishIn(ctx, { type: 'throttle.block', outcome: 'failure', reason: 'throttled', ...only });
    return { status: 'failure', reason: 'throttled', retryAfterSeconds };
  }

  private async refuse(ctx: AuthnContext, s: AuthenticationStrategy, reason: string, answer: AuthnFailure, extra: Partial<AuthnEventBody> = {}): Promise<Failure> {
    await this.Auditor.publishIn(ctx, { type: this.eventOf(s), outcome: 'failure', strategy: s.name, reason, ...extra });
    return fail(answer);
  }

  /**
   * Publishes what a session that was just issued or elevated did. Every event goes to the blocking listeners first;
   * the others hear any of them only when all were taken, so no webhook or queue event announces a login that did not
   * stand. When a blocking listener stops one, the session is revoked before the failure goes on: no session outlives
   * a login that could not be announced.
   */
  private async announce(ctx: AuthnContext, session: SessionHandle, ...events: AuthnEventBody[]): Promise<void> {
    let told = 0;
    const tells: (() => Promise<void>)[] = [];
    try {
      for (const e of events) {
        told++;
        tells.push(await this.Auditor.holdIn(ctx, e));
      }
    } catch (err) {
      // A failed revocation must not replace the 503: no client holds the session, which lives until it expires.
      await this.Sessions.revoke(session).catch((revokeErr: unknown) => this.AuditLog.warn({ errorClass: errorClass(revokeErr) }, 'authn: a session whose announcement was stopped could not be revoked (${errorClass})'));
      // Each event up to the stopped one again, as a failure: a listener that took an earlier one as a success learns
      // that it did not stand, and the refusal is recorded. A failure event is never stopped.
      for (const e of events.slice(0, told)) await this.Auditor.publishIn(ctx, { ...e, outcome: 'failure', reason: 'listener_failed' });
      throw err;
    }
    for (const tell of tells) await tell();
  }

  /** Interactive strategies log in; the others are uses of a token or a key. */
  private eventOf(s: AuthenticationStrategy): AuthnEventType {
    if (s.interactive) return 'login';
    return s.kinds.some((k) => KEY_KINDS.has(k)) ? 'key.use' : 'token.use';
  }

  private async handleOf(h: SessionHandle): Promise<string | undefined> {
    return (await this.Sessions.restore(h.id))?.facts.sessionHandle;
  }

}
