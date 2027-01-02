import { Configuration, resolveNamedService } from '@spinajs/configuration';
import '@spinajs/authn/register-schema';
import { Autoinject, Container, LazyInject, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Ok } from '@spinajs/http';
import type { ICookie, Unauthorized } from '@spinajs/http';
import { AuthnAudit, MFA_POLICY_SERVICE, mfaEnrolmentRefusal } from '@spinajs/authn';
import { AuthnResponseExtension, AuthnService, MfaPolicy, PrincipalFactory, SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, IdentityRef, MfaStep, Principal, Session, SessionHandle } from '@spinajs/authn/contracts';

import { unauthenticated } from '../policies/v3/errors.js';
import { stampClient } from './client.js';
import type { AuthnClientContext } from './client.js';
import { contextOf } from './context.js';
import { NO_STORE, authnClearedSessionCookie, authnFailureResponse, authnSessionCookie } from './responses.js';

export type AnswerKind = 'login' | 'mfa' | 'role-switch' | 'impersonation' | 'whoami';

/** `steps` without the factor `session` signed in with, which is no second factor for it (AuthnService refuses it). */
export const secondSteps = (session: Session, steps: Iterable<string>): string[] => [...steps].filter((name) => name !== session.facts.method);

/** What every successful answer says about the principal; never a session id, handle or storage key. */
function summaryOf(p: Principal): Record<string, unknown> {
  const a = p.authn;
  return {
    Identity: { type: p.type, id: p.id },
    Authn: a
      ? {
          method: a.method,
          strategy: a.strategy,
          assurance: a.assurance,
          mfa: [...a.mfa],
          authenticatedAt: a.authenticatedAt instanceof Date ? a.authenticatedAt.toISOString() : a.authenticatedAt,
          ...(a.impersonator ? { impersonator: { type: a.impersonator.type, id: a.impersonator.id } } : {}),
        }
      : null,
  };
}

/** The login behind every login route, and the answers of the routes that start, raise or show a session. */
@PerChildInstance()
export class LoginAnswers {
  @Autoinject(Container)
  protected Container!: IContainer;

  @Autoinject(Configuration)
  protected Configuration!: Configuration;

  @Autoinject(SessionIssuer)
  protected Sessions!: SessionIssuer;

  // Lazy: an eager AuthnService builds its checked neighbours, missing in apps without them.
  @LazyInject(AuthnService)
  protected Authn!: Promise<AuthnService>;

  @LazyInject(PrincipalFactory)
  protected Principals!: Promise<PrincipalFactory>;

  @LazyInject(AuthnAudit)
  protected Audit!: Promise<AuthnAudit>;

  @LazyInject(Array.ofType(AuthnResponseExtension))
  protected Extensions!: Promise<AuthnResponseExtension[]>;

  /**
   * A login route's answer: ends a session the caller already holds, then authenticates `credentials` (null: missing or
   * malformed, a failed login). Success: the session cookie and the principal summary with the login extensions; MFA
   * required: `{ MfaRequired, MfaEnrol }` (pendingAnswer) with the pending session cookie; any failure: the login failure
   * answer, plus Retry-After when throttled, clearing the ended session's cookie.
   */
  public async completeLogin(client: AuthnClientContext, credentials: Credentials | null): Promise<Ok | Unauthorized> {
    const held = client.session;
    if (held) {
      await this.Sessions.revoke(held.handle);
      await this.auditEnded(contextOf(client, 'login'), held, 'session.revoke', 'login');
    }
    const cleared: ICookie[] = held ? [authnClearedSessionCookie(this.Configuration)] : [];
    if (credentials === null) return authnFailureResponse(undefined, cleared);

    const authn = await this.Authn;
    const result = await authn.authenticate(credentials, contextOf(client, 'login'));
    if (result.status === 'failure') return authnFailureResponse(result.reason === 'throttled' ? result.retryAfterSeconds : undefined, cleared);
    if (result.status === 'mfa_required') {
      await stampClient(this.Sessions, result.pending, client);
      const pending = await this.Sessions.restore(result.pending.id);
      if (!pending) return authnFailureResponse(undefined, cleared);
      const body = await this.pendingAnswer(pending.identity, secondSteps(pending, result.steps));
      return new Ok(body, { Coockies: [authnSessionCookie(this.Configuration, result.pending)], Headers: [NO_STORE] });
    }
    // A strategy that takes these credentials but issues no session cannot log anyone in here.
    if (!result.session) return authnFailureResponse(undefined, cleared);
    await stampClient(this.Sessions, result.session, client);
    const principal = await this.startedPrincipal(result.session, await authn.principalOf(result));
    return new Ok(await this.answerFor('login', principal), { Coockies: [authnSessionCookie(this.Configuration, result.session)], Headers: [NO_STORE] });
  }

  /**
   * The principal a login or an MFA completion answers with: narrowed, as every later request on the session is, by the
   * ActiveRole an `authn.session.start` hook gave `handle`, the active session it has just issued.
   */
  public async startedPrincipal(handle: SessionHandle, principal: Principal): Promise<Principal> {
    const session = await this.Sessions.restore(handle.id);
    if (!session) throw unauthenticated('the session has ended');
    const ceiling = session.roleCeiling;
    return ceiling ? (await this.Principals).principalOf(session.identity, session.facts, { ceiling }) : principal;
  }

  /**
   * Audits the end of `session` by this request: `type` for the session, plus `impersonation.end` with `reason` when it
   * was an impersonation, which AuthnImpersonationService audits only for its own stop and expiry.
   */
  public async auditEnded(ctx: AuthnContext, session: Session, type: 'logout' | 'session.revoke', reason: string): Promise<void> {
    const { sessionHandle, impersonator } = session.facts;
    const about = { identity: { type: session.identity.type, id: session.identity.id }, ...(sessionHandle ? { session: sessionHandle } : {}) };
    const actor = impersonator ? { actor: { type: impersonator.type, id: impersonator.id } } : {};
    const audit = await this.Audit;
    await audit.publishIn(ctx, { type, outcome: 'success', reason, ...about, ...actor });
    if (impersonator) await audit.publishIn(ctx, { type: 'impersonation.end', outcome: 'success', reason, ...about, ...actor });
  }

  /** The principal summary, then each registered AuthnResponseExtension in turn (users adds `Access`). */
  public async answerFor(kind: AnswerKind, principal: Principal, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const body: Record<string, unknown> = { ...summaryOf(principal), ...extra };
    const extensions = await this.Extensions;
    // A resolve of the abstract base itself would leave an instance of it in the list; it extends nothing.
    for (const ext of extensions.filter((e) => e?.constructor !== AuthnResponseExtension && typeof e?.extend === 'function')) await ext.extend(kind, principal, body);
    return body;
  }

  /** The policy `authn.mfa.policy.service` names, looked up per call. */
  public mfaPolicy(): Promise<MfaPolicy> {
    return resolveNamedService(this.Container, 'authn.mfa.policy.service', MfaPolicy, MFA_POLICY_SERVICE);
  }

  /**
   * The steps a pending session waits for, its own login factor left out; for one issued with no steps the MFA policy is
   * asked as completeMfa asks it. A policy refusal over the stored enrolments gives no step: MFA verify then answers its
   * usual failure, whoami an empty list.
   */
  public async pendingSteps(session: Session): Promise<string[]> {
    const stored = session.pendingSteps;
    if (stored) return secondSteps(session, stored);
    const policy = await this.mfaPolicy();
    try {
      return secondSteps(session, await policy.required(session.identity, { method: session.facts.method, strategy: session.facts.strategy }));
    } catch (err) {
      if (mfaEnrolmentRefusal(err)) return [];
      throw err;
    }
  }

  /**
   * What a pending session is told, nothing about the principal: `MfaRequired`, the steps it waits for, and `MfaEnrol`,
   * those of them the identity has not enrolled in, which it must enrol (`POST /user/mfa`) before it can verify them. A
   * step the MFA policy does not list counts as enrolled: no route could enrol it.
   */
  public async pendingAnswer(identity: IdentityRef, steps: readonly string[]): Promise<{ MfaRequired: string[]; MfaEnrol: string[] }> {
    const listed: ReadonlyMap<string, MfaStep> = steps.length > 0 ? await (await this.mfaPolicy()).steps() : new Map();
    const enrol: string[] = [];
    for (const name of steps) {
      const step = listed.get(name);
      if (step && !(await step.enrolled(identity))) enrol.push(name);
    }
    return { MfaRequired: [...steps], MfaEnrol: enrol };
  }
}
