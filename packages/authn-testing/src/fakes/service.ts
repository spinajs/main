import { AuthnAudit } from '@spinajs/authn/audit';
import type { AuthnAuditOverOptions } from '@spinajs/authn/audit';
import { AuthnService, SessionEnded } from '@spinajs/authn/contracts';
import { DEFAULT_IPV6_PREFIX, throttleIp } from '@spinajs/authn/ip-key';
import { hookFailure } from '@spinajs/authn/hooks';
import type { Hooks } from '@spinajs/hooks';
import type { AuthnLoginIdentifiedInput } from '@spinajs/authn/hooks';
import type { AuthenticationResult, AuthenticationStrategy, AuthnContext, AuthnEvent, AuthnEventListener, AuthnFacts, AuthnFailure, AuthnThrottle, Credentials, ExternalSubject, IdentityLinkStore, IdentityRef, IdentityStatus, IdentityStore, MfaPolicy, MfaStep, PrincipalFactory, Principal, SessionHandle, SessionIssuer, StrategyOutcome, ThrottleFlow, ThrottleKey } from '@spinajs/authn/contracts';

export interface FakeAuthnServiceDeps {
  readonly strategies: readonly AuthenticationStrategy[];
  readonly throttle: AuthnThrottle;
  readonly identities: IdentityStore;
  readonly links: IdentityLinkStore;
  readonly linking: { readonly jit: boolean; readonly byVerifiedEmail: boolean };
  readonly policy: MfaPolicy;
  readonly steps: readonly MfaStep[];
  readonly sessions: SessionIssuer;
  /** Read at publish time, so a listener may be added after the service is built. */
  readonly listeners: readonly AuthnEventListener[];
  readonly principals: PrincipalFactory;
  /** `authn.throttle.ipv6Prefix`; 64 when unset. */
  readonly ipv6Prefix?: number;
  /** The runner of `authn.login.identified`, which an interactive login runs after its status check, before MFA and the session. */
  readonly hooks?: Hooks;
  /** `authn.login.requireVerifiedAddress`: an interactive login of an address the store reports unverified answers `unverified_address`. */
  readonly requireVerifiedAddress?: boolean;
  /** Where a failing listener and a failed revocation are reported, as the core's `authn-audit` log; default none. */
  readonly log?: AuthnAuditOverOptions['log'];
}

type Success = Extract<AuthenticationResult, { status: 'success' }>;
type Failure = Extract<AuthenticationResult, { status: 'failure' }>;

const failure = (reason: AuthnFailure): Failure => ({ status: 'failure', reason });
const throttled = (retryAfterSeconds: number): Failure => ({ status: 'failure', reason: 'throttled', retryAfterSeconds });

type Verdict = { allowed: true } | { allowed: false; retryAfterSeconds: number };

type Delivery = ReturnType<typeof AuthnAudit.over>;

const KEY_KINDS: ReadonlySet<string> = new Set(['jws-assertion', 'http-signature']);

/** The optional `peek` of @spinajs/authn's PeekableThrottle: whether a delay holds any key, counting nothing. */
type Peek = (keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext) => Promise<Verdict>;

/**
 * The authentication flow over the contracts, for lanes that need a `service` port before N1's AuthnService:
 * route by credential kind, count the attempt (strategy keys + ip) before verify (a per-request strategy over a throttle
 * with `peek`: peek before verify and count failures only, K5), audit every failure with its real reason, answer
 * status refusals as invalid_credentials, link or provision external subjects, run `authn.login.identified` before
 * any session, issue a pending session when MFA is required, elevate on completeMfa, reissue on stepUp (both refuse the step
 * named as the login's method), and re-authenticate without touching the session. A fake, not N1's implementation: unlike the core it links before the status check.
 */
export class FakeAuthnService extends AuthnService {
  /** Subclasses may turn this off to claim the slot only after verification (the A05 mutation check). */
  protected countBeforeVerify = true;

  constructor(protected readonly d: FakeAuthnServiceDeps) {
    super();
  }

  strategies(): readonly AuthenticationStrategy[] {
    return this.d.strategies;
  }

  /** The audit reason of a status that refuses login, or null. */
  protected statusReason(st: IdentityStatus): string | null {
    if (!st.exists) return 'unknown_identity';
    if (st.deleted) return 'deleted';
    if (st.banned) return 'banned';
    if (!st.active) return 'inactive';
    return null;
  }

  private current?: { readonly listeners: readonly AuthnEventListener[]; readonly delivery: Delivery };
  // Deliveries over a listener list that has changed since; they may still hold detached events.
  private readonly retired = new Set<Delivery>();

  /** Delivered as AuthnAudit delivers: blocking listeners first. */
  protected async audit(ctx: AuthnContext, e: Omit<AuthnEvent, 'at' | 'ip' | 'userAgent'>): Promise<void> {
    await this.delivery().publishIn(ctx, e);
  }

  /** As `AuthnAudit.holdIn`: the blocking listeners take the event; the resolved function tells the others. */
  protected hold(ctx: AuthnContext, e: Omit<AuthnEvent, 'at' | 'ip' | 'userAgent'>): Promise<() => Promise<void>> {
    return this.delivery().holdIn(ctx, e);
  }

  /** As the core publishes a non-interactive success: returns at once, and no listener can stop it. */
  protected auditDetached(ctx: AuthnContext, e: Omit<AuthnEvent, 'at' | 'ip' | 'userAgent'>): void {
    this.delivery().publishDetached(ctx, e);
  }

  /** As `AuthnAudit.settled()`: resolves when every detached event published so far has been delivered and every listener has flushed. */
  async settled(): Promise<void> {
    const retired = [...this.retired];
    this.retired.clear();
    await Promise.all(retired.map((d) => d.settled()));
    await this.delivery().settled();
  }

  // One delivery per listener list, so only settled() flushes, as in the core; `d.listeners` is still read at every publish.
  private delivery(): Delivery {
    const listeners = this.d.listeners;
    const current = this.current;
    if (current && current.listeners.length === listeners.length && current.listeners.every((l, i) => l === listeners.at(i))) return current.delivery;
    if (current) this.retired.add(current.delivery);
    const delivery = AuthnAudit.over(listeners, this.d.log ? { log: this.d.log } : {});
    this.current = { listeners: [...listeners], delivery };
    return delivery;
  }

  /**
   * As the core: the other listeners hear the events only after the blocking ones took every one. A session whose
   * announcement a blocking listener stopped is revoked, and the told events go out again as failures.
   */
  private async announce(ctx: AuthnContext, session: SessionHandle, ...events: Omit<AuthnEvent, 'at' | 'ip' | 'userAgent'>[]): Promise<void> {
    let told = 0;
    const tells: (() => Promise<void>)[] = [];
    try {
      for (const e of events) {
        told++;
        tells.push(await this.hold(ctx, e));
      }
    } catch (err) {
      await this.d.sessions.revoke(session).catch((revokeErr: unknown) => this.d.log?.warn({ errorClass: revokeErr instanceof Error ? revokeErr.name : typeof revokeErr }, 'authn: a session whose announcement was stopped could not be revoked (${errorClass})'));
      for (const e of events.slice(0, told)) await this.audit(ctx, { ...e, outcome: 'failure', reason: 'listener_failed' });
      throw err;
    }
    for (const tell of tells) await tell();
  }

  private keysFor(base: readonly ThrottleKey[], ctx: AuthnContext): ThrottleKey[] {
    return [...base, ...(ctx.ip ? [{ kind: 'ip', value: ctx.ip }] : [])];
  }

  /** Past an existing link, each way needs the global switch and the strategy's own `linkingFor` switch (K6). */
  private async linkedIdentity(s: AuthenticationStrategy, external: ExternalSubject): Promise<IdentityRef | null> {
    const link = await this.d.links.find(external.provider, external.subject);
    if (link) return link.identity;
    const linkingFor = (s as { linkingFor?: (e: ExternalSubject) => { jit?: unknown; byVerifiedEmail?: unknown } }).linkingFor;
    let own: { jit?: unknown; byVerifiedEmail?: unknown } = {};
    try {
      if (typeof linkingFor === 'function') own = linkingFor.call(s, external) ?? {};
    } catch {
      own = {};
    }
    let id: IdentityRef | null = null;
    if (this.d.linking.byVerifiedEmail && own.byVerifiedEmail === true && external.emailVerified && external.email) {
      id = await this.d.identities.findByLogin(external.email);
    }
    if (!id && this.d.linking.jit && own.jit === true && this.d.identities.provision) {
      id = await this.d.identities.provision(external);
    }
    if (id) await this.d.links.link(id, external);
    return id;
  }

  private async handleOf(h: SessionHandle): Promise<string | undefined> {
    return (await this.d.sessions.restore(h.id))?.facts.sessionHandle;
  }

  /**
   * As the core (K6): account keys apart per kind of strategy, and a per-request one scoped by ip, so nobody elsewhere
   * can hold it in backoff. The ip is its throttle form: an IPv6 client shares its prefix (L3).
   */
  private loginKeys(s: AuthenticationStrategy, c: Credentials, ctx: AuthnContext): ThrottleKey[] {
    const prefix = s.interactive ? 'login:' : 'request:';
    const ip = ctx.ip ? throttleIp(ctx.ip, this.d.ipv6Prefix ?? DEFAULT_IPV6_PREFIX) : undefined;
    const given = s.throttleKeys(c, ctx).filter((k) => !ip || k.kind !== 'account-ip');
    const accounts = given.filter((k) => k.kind === 'account').map((k) => ({ kind: k.kind, value: `${prefix}${k.value}` }));
    const own = given.map((k) => {
      if (k.kind === 'account-ip') return { kind: k.kind, value: `${prefix}${k.value}` };
      if (k.kind !== 'account') return k;
      return { kind: k.kind, value: s.interactive ? `${prefix}${k.value}` : `${prefix}${k.value}|${ip ?? ''}` };
    });
    if (!ip) return own;
    return [...own, ...accounts.map((k) => ({ kind: 'account-ip', value: `${k.value}|${ip}` })), { kind: 'ip', value: ip }];
  }

  async authenticate(c: Credentials, ctx: AuthnContext): Promise<AuthenticationResult> {
    const s = this.d.strategies.find((x) => x.kinds.includes(c.kind));
    if (!s) {
      await this.audit(ctx, { type: 'login', outcome: 'failure', reason: 'unsupported_credentials' });
      return failure('unsupported_credentials');
    }
    const keys = this.loginKeys(s, c, ctx);
    const refuse = async (t: Verdict) => {
      if (t.allowed) return null;
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', strategy: s.name, reason: 'throttled' });
      return throttled(t.retryAfterSeconds);
    };
    const peek = (this.d.throttle as { peek?: Peek }).peek;
    if (this.countBeforeVerify && !s.interactive && typeof peek === 'function') {
      const early = await refuse(await peek.call(this.d.throttle, keys, 'login', ctx));
      if (early) return early;
      const r = await this.settle(s, await s.verify(c, ctx), keys, ctx);
      return r.status === 'success' ? r : ((await refuse(await this.d.throttle.attempt(keys, 'login', ctx))) ?? r);
    }
    const gate = async () => refuse(await this.d.throttle.attempt(keys, 'login', ctx));
    const early = this.countBeforeVerify ? await gate() : null;
    if (early) return early;
    const r = await s.verify(c, ctx);
    const late = this.countBeforeVerify ? null : await gate();
    if (late) return late;
    return this.settle(s, r, keys, ctx);
  }

  private async settle(s: AuthenticationStrategy, r: StrategyOutcome, keys: readonly ThrottleKey[], ctx: AuthnContext): Promise<AuthenticationResult> {
    if (!r.ok) {
      await this.audit(ctx, { type: 'login', outcome: 'failure', strategy: s.name, reason: r.reason });
      return r.reason === 'throttled' ? throttled(Number.isInteger(r.retryAfterSeconds) && r.retryAfterSeconds! > 0 ? r.retryAfterSeconds! : 1) : failure(r.reason);
    }
    const id = r.identity ?? (r.external ? await this.linkedIdentity(s, r.external) : null);
    if (!id) {
      await this.audit(ctx, { type: 'login', outcome: 'failure', strategy: s.name, reason: 'not_linked' });
      return failure('not_linked');
    }
    const status = await this.d.identities.status(id);
    const unverified = s.interactive && this.d.requireVerifiedAddress === true && status.addressVerified === false;
    const refused = this.statusReason(status) ?? (unverified ? 'unverified_address' : null);
    if (refused) {
      await this.audit(ctx, { type: 'login', outcome: 'failure', strategy: s.name, identity: id, reason: refused });
      return failure(refused === 'unverified_address' ? 'unverified_address' : 'invalid_credentials');
    }
    if (s.interactive && this.d.hooks) {
      const input: AuthnLoginIdentifiedInput = { identity: id, strategy: s.name, method: r.method, ...(r.external ? { external: r.external } : {}), attributes: r.attributes ?? {}, ctx };
      return this.d.hooks.run('authn.login.identified', input, (i) => this.admit(s, r, id, keys, ctx, i.attributes), {
        mutable: ['attributes'],
        onRefused: async (refusal) => {
          await this.audit(ctx, { type: 'login', outcome: 'failure', strategy: s.name, identity: id, ...hookFailure(refusal) });
          return failure('invalid_credentials');
        },
      });
    }
    return this.admit(s, r, id, keys, ctx, r.attributes);
  }

  /** The login past its status check; `attributes` are those a hook may have replaced. */
  private async admit(s: AuthenticationStrategy, r: Extract<StrategyOutcome, { ok: true }>, id: IdentityRef, keys: readonly ThrottleKey[], ctx: AuthnContext, attributes: Readonly<Record<string, unknown>> | undefined): Promise<AuthenticationResult> {
    await this.d.throttle.succeed(keys, 'login');
    const external = r.external ? { external: { provider: r.external.provider, ...(typeof r.external.sid === 'string' && r.external.sid.length > 0 ? { sid: r.external.sid } : {}) } } : {};
    const facts = { method: r.method, strategy: s.name, assurance: r.assurance ?? ('aal1' as const), mfa: [] as string[], ...(s.interactive && r.mfaAt ? { mfaAt: r.mfaAt } : {}), ...external };
    const extra = { ...(r.ceiling ? { ceiling: r.ceiling } : {}), ...(r.delegation ? { delegation: r.delegation } : {}), ...(attributes && (r.attributes || Object.keys(attributes).length > 0) ? { attributes } : {}) };
    if (!s.interactive) {
      this.auditDetached(ctx, { type: s.kinds.some((k) => KEY_KINDS.has(k)) ? 'key.use' : 'token.use', outcome: 'success', strategy: s.name, identity: id });
      return { status: 'success', identity: id, facts, ...extra };
    }
    const steps = await this.d.policy.required(id, facts);
    if (steps.length > 0) {
      const pending = await this.d.sessions.issue(id, { ...facts, authenticatedAt: ctx.now }, { pending: { steps }, client: ctx });
      await this.announce(ctx, pending, { type: 'mfa.challenge', outcome: 'success', strategy: s.name, identity: id, session: await this.handleOf(pending) });
      return { status: 'mfa_required', pending, steps };
    }
    const session = await this.d.sessions.issue(id, { ...facts, authenticatedAt: ctx.now }, { client: ctx });
    const handle = await this.handleOf(session);
    await this.announce(ctx, session, { type: 'login', outcome: 'success', strategy: s.name, identity: id, session: handle }, { type: 'session.issue', outcome: 'success', strategy: s.name, identity: id, session: handle });
    return { status: 'success', identity: id, facts: { ...facts, sessionHandle: handle }, session, ...extra };
  }

  async completeMfa(pending: SessionHandle, step: string, response: string, ctx: AuthnContext): Promise<AuthenticationResult> {
    const restored = await this.d.sessions.restore(pending.id);
    if (!restored || restored.handle.state !== 'pending') {
      return failure('invalid_credentials');
    }
    const id = restored.identity;
    const mfaStep = this.d.steps.find((x) => x.name === step);
    const recovery = step === 'recovery' ? this.d.steps.filter((x) => typeof x.verifyRecovery === 'function') : [];
    if (!mfaStep && recovery.length === 0) {
      await this.audit(ctx, { type: 'mfa.verify', outcome: 'failure', identity: id, reason: 'unknown_step' });
      return failure('invalid_credentials');
    }
    const keys = this.keysFor(
      [
        { kind: 'account', value: id.id },
        { kind: 'account-ip', value: `${id.id}|${ctx.ip ?? ''}` },
      ],
      ctx,
    );
    const t = await this.d.throttle.attempt(keys, 'mfa', ctx);
    if (!t.allowed) {
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', identity: id, reason: 'throttled' });
      return throttled(t.retryAfterSeconds);
    }
    if (step === restored.facts.method) {
      await this.audit(ctx, { type: 'mfa.verify', outcome: 'failure', identity: id, reason: 'same_factor' });
      return failure('invalid_credentials');
    }
    let ok = false;
    if (mfaStep) {
      ok = await mfaStep.verify(id, response);
    } else {
      for (const r of recovery) ok = ok || (await r.verifyRecovery!(id, response));
    }
    if (!ok) {
      await this.audit(ctx, { type: 'mfa.verify', outcome: 'failure', identity: id, reason: 'invalid_code' });
      return failure('invalid_credentials');
    }
    await this.d.throttle.succeed(keys, 'mfa');
    const session = await this.d.sessions.elevate(pending, { assurance: 'aal2', mfa: [step], mfaAt: ctx.now });
    const now = await this.d.sessions.restore(session.id);
    const { authenticatedAt: _at, ...facts } = now!.facts;
    await this.announce(ctx, session, { type: 'mfa.verify', outcome: 'success', identity: id, session: facts.sessionHandle }, { type: 'login', outcome: 'success', strategy: facts.strategy, identity: id, session: facts.sessionHandle });
    return { status: 'success', identity: id, facts, session };
  }

  async reauthenticate(session: SessionHandle, c: Credentials, ctx: AuthnContext): Promise<boolean> {
    const restored = await this.d.sessions.restore(session.id);
    const s = this.d.strategies.find((x) => x.kinds.includes(c.kind));
    if (!restored || restored.handle.state !== 'active' || !s) {
      return false;
    }
    const id = restored.identity;
    const keys = this.keysFor(
      [
        { kind: 'account', value: id.id },
        { kind: 'account-ip', value: `${id.id}|${ctx.ip ?? ''}` },
      ],
      ctx,
    );
    if (!(await this.d.throttle.attempt(keys, 'reauth', ctx)).allowed) {
      return false;
    }
    const r = await s.verify(c, ctx);
    // As the core: an external subject proves the session's identity only through its existing link.
    const verified = r.ok ? (r.identity ?? (r.external ? (await this.d.links.find(r.external.provider, r.external.subject))?.identity : undefined)) : undefined;
    const ok = verified !== undefined && verified.type === id.type && verified.id === id.id;
    await this.audit(ctx, { type: 'reauth', outcome: ok ? 'success' : 'failure', identity: id, strategy: s.name });
    if (ok) {
      await this.d.throttle.succeed(keys, 'reauth');
    }
    return ok;
  }

  async reauthenticateSession(session: SessionHandle, c: Credentials, ctx: AuthnContext): Promise<AuthenticationResult> {
    if (!(await this.reauthenticate(session, c, ctx))) return failure('invalid_credentials');
    const next = await this.d.sessions.reissue(session, { authenticatedAt: ctx.now });
    const stored = await this.d.sessions.restore(next.id);
    if (!stored) throw new SessionEnded();
    const { authenticatedAt: _at, ...facts } = stored.facts;
    return { status: 'success', identity: stored.identity, facts, session: next };
  }

  async stepUp(session: SessionHandle, step: string, response: string, ctx: AuthnContext): Promise<AuthenticationResult> {
    const restored = await this.d.sessions.restore(session.id);
    if (!restored || restored.handle.state !== 'active' || restored.facts.impersonator) {
      return failure('invalid_credentials');
    }
    const id = restored.identity;
    const keys = this.keysFor(
      [
        { kind: 'account', value: id.id },
        { kind: 'account-ip', value: `${id.id}|${ctx.ip ?? ''}` },
      ],
      ctx,
    );
    const t = await this.d.throttle.attempt(keys, 'mfa', ctx);
    if (!t.allowed) {
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', identity: id, reason: 'throttled' });
      return throttled(t.retryAfterSeconds);
    }
    if (step === restored.facts.method) {
      await this.audit(ctx, { type: 'mfa.verify', outcome: 'failure', identity: id, reason: 'same_factor' });
      return failure('invalid_credentials');
    }
    let ok = false;
    for (const s of this.d.steps) {
      if (!(await s.enrolled(id))) continue;
      if (step === 'recovery' && typeof s.verifyRecovery === 'function') ok = ok || (await s.verifyRecovery(id, response));
      else if (s.name === step) ok = await s.verify(id, response);
    }
    if (!ok) {
      await this.audit(ctx, { type: 'mfa.verify', outcome: 'failure', identity: id, reason: 'invalid_code' });
      return failure('invalid_credentials');
    }
    await this.d.throttle.succeed(keys, 'mfa');
    const next = await this.d.sessions.reissue(session, { assurance: 'aal2', mfa: [step], mfaAt: ctx.now });
    const { authenticatedAt: _at, ...facts } = (await this.d.sessions.restore(next.id))!.facts;
    await this.announce(ctx, next, { type: 'mfa.verify', outcome: 'success', identity: id, session: facts.sessionHandle }, { type: 'session.rotate', outcome: 'success', reason: 'step_up', identity: id, session: facts.sessionHandle });
    return { status: 'success', identity: id, facts, session: next };
  }

  async principalOf(result: Success): Promise<Principal> {
    const stored = result.session ? (await this.d.sessions.restore(result.session.id))?.facts : undefined;
    const facts: AuthnFacts = stored ?? { ...result.facts, authenticatedAt: new Date() };
    return this.d.principals.principalOf(result.identity, facts, { ceiling: result.ceiling, attributes: result.attributes });
  }
}
