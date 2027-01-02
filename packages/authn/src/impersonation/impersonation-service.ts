import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { Hooks } from '@spinajs/hooks';
import { Log, Logger } from '@spinajs/log-common';
import { TimeSpan, isNonEmptyString, isPlainObject, isValidDate } from '@spinajs/util';

import { AuthnListenerFailed } from '../contracts/audit.js';
import type { AuthnEventType } from '../contracts/audit.js';
import type { AuthnContext, Credentials, IdentityRef } from '../contracts/credentials.js';
import { errorClass, isRef } from '../support/guards.js';
import { beyondLifetime } from '../support/lifetime.js';
import { ImpersonationGuard } from '../contracts/impersonation.js';
import { sameRef } from '../contracts/principal.js';
import type { AuthnFacts, Ceiling, Principal, PrincipalRef } from '../contracts/principal.js';
import { PrincipalFactory } from '../contracts/service.js';
import { SessionIssuer } from '../contracts/session.js';
import type { SessionHandle } from '../contracts/session.js';
import { AuthnAudit } from '../audit/authn-audit.js';
import { FreshAuthCheck } from '../freshauth/fresh-auth-check.js';
import { IdentityStatusCheck } from '../identity/identity-status-check.js';
import { SessionKeys } from '../contracts/session-state.js';
import type { Session } from '../contracts/session-state.js';
import { hookRefusalOf, hookView } from '../hooks.js';

export type ImpersonationStart = { readonly ok: true; readonly session: SessionHandle } | { readonly ok: false };

type Denial = { readonly reason: string; readonly data?: Readonly<Record<string, unknown>> };

type Ending = { readonly type: AuthnEventType; readonly reason: string };

type Block = { readonly startedAt: Date; readonly actorCeiling?: Ceiling };

type Live = { readonly block: Block } | { readonly ending: Ending };

/** One start or stop: what its audit events say, and the session it issued so far. */
interface Attempt {
  readonly type: 'impersonation.start' | 'impersonation.end';
  readonly ctx: AuthnContext;
  who: { readonly identity?: IdentityRef; readonly actor?: IdentityRef };
  from: { readonly session?: string };
  issued?: SessionHandle;
}

const refOf = (r: PrincipalRef): IdentityRef => ({ type: r.type, id: r.id });

const handleOf = (stored: Session): { session?: string } => (isNonEmptyString(stored.facts.sessionHandle) ? { session: stored.facts.sessionHandle } : {});

const startOf = (issued: SessionHandle | null): ImpersonationStart => (issued ? { ok: true, session: issued } : { ok: false });

/** The facts of the impersonator's own session, rebuilt from those of an impersonation session. */
function ownFacts(f: AuthnFacts): AuthnFacts {
  return { method: f.method, strategy: f.strategy, assurance: f.assurance, mfa: [...f.mfa], authenticatedAt: f.authenticatedAt, ...(f.mfaAt ? { mfaAt: f.mfaAt } : {}) };
}

/** The actor's facts for the guard: its own, through the session it acts through now. */
function actingFacts(f: AuthnFacts): AuthnFacts {
  return { ...ownFacts(f), ...(isNonEmptyString(f.sessionHandle) ? { sessionHandle: f.sessionHandle } : {}) };
}

/**
 * Impersonation (design §22.14, A20, SR-06): start and stop issue a new session and revoke the old one. Only the call
 * whose revoke ended the old session keeps its new one, so parallel starts or stops on one session, in any process, let
 * one through. An ended impersonation answers null, never the impersonator, because a request cannot rotate the cookie.
 * One per container (D11).
 */
@PerChildInstance()
export class AuthnImpersonationService extends AsyncService {
  @Config('authn.impersonation.requirePassword')
  protected RequirePassword: boolean;

  @Config('authn.impersonation.requireMfa')
  protected RequireMfa: boolean;

  @Config('authn.impersonation.maxMinutes')
  protected MaxMinutes: number;

  @Config('authn.impersonation.clockSkewSeconds')
  protected ClockSkewSeconds: number;

  @Config('authn.session.expiration.maxLifetime')
  protected MaxLifetimeMinutes: number;

  @Autoinject(SessionIssuer, { check: true })
  protected Sessions: SessionIssuer;

  @Autoinject(IdentityStatusCheck)
  protected Status: IdentityStatusCheck;

  @Autoinject(PrincipalFactory, { check: true })
  protected Principals: PrincipalFactory;

  @Autoinject(ImpersonationGuard, { optional: true })
  protected Guard: ImpersonationGuard | undefined;

  @Autoinject(FreshAuthCheck)
  protected Fresh: FreshAuthCheck;

  @Autoinject(AuthnAudit)
  protected Auditor: AuthnAudit;

  @Logger('authn-audit')
  protected AuditLog: Log;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  /**
   * The target, as a request of the active impersonation session `stored` acts; null for any other session, and when
   * the impersonation is over. `SessionPrincipals` asks it; ask that one for the principal of a session.
   */
  public async principalOf(stored: Session, ctx: AuthnContext): Promise<Principal | null> {
    const impersonator = stored.facts.impersonator;
    if (!impersonator) return null;
    const live = this.live(stored, ctx);
    if ('ending' in live) return this.end(ctx, stored, live.ending.type, live.ending.reason);
    const actorRefused = await this.Status.refusal(refOf(impersonator));
    if (actorRefused) return this.end(ctx, stored, 'impersonation.end', `impersonator_${actorRefused}`);
    const targetRefused = await this.Status.refusal(stored.identity);
    if (targetRefused) return this.end(ctx, stored, 'impersonation.end', `target_${targetRefused}`);
    const denied = await this.denial(refOf(impersonator), actingFacts(stored.facts), stored.identity, live.block.actorCeiling);
    if (denied) return this.end(ctx, stored, 'impersonation.end', denied.reason, denied.data);
    return this.Principals.principalOf(stored.identity, stored.facts, stored.roleCeiling ? { ceiling: stored.roleCeiling } : {});
  }

  /** `reauth` is verified only when `requirePassword` is on and the session is not fresh. */
  public async start(session: SessionHandle, target: IdentityRef, ctx: AuthnContext, reauth?: Credentials): Promise<ImpersonationStart> {
    const attempt: Attempt = { type: 'impersonation.start', ctx, who: {}, from: {} };
    try {
      const stored = await this.active(session);
      if (!stored) return startOf(await this.refuse(attempt, 'not_active'));
      const actor = refOf(stored.identity);
      attempt.who = { actor, ...(isRef(target) ? { identity: refOf(target) } : {}) };
      attempt.from = handleOf(stored);
      const refused = await this.startRefusal(stored, target, ctx, reauth);
      if (refused) return startOf(await this.refuse(attempt, refused.reason, refused.data));
      const targetRef = refOf(target);
      const ceiling = stored.roleCeiling;

      const swap = async (): Promise<ImpersonationStart> => {
        const block = { startedAt: ctx.now.toISOString(), ...(ceiling ? { actorRoles: [...(ceiling.roles ?? [])] } : {}) };
        return startOf(await this.swap(attempt, stored, targetRef, { ...ownFacts(stored.facts), impersonator: actor }, [SessionKeys.Impersonation.name, block]));
      };
      if (!this.Hooks.has('authn.impersonation.start')) return await swap();
      const actorPrincipal = await this.Principals.principalOf(stored.identity, actingFacts(stored.facts), ceiling ? { ceiling } : {});
      return await this.Hooks.run('authn.impersonation.start', { session: hookView(session), target: hookView(targetRef), actor: hookView(actorPrincipal), ctx: hookView(ctx) }, swap, { mutable: [] });
    } catch (err) {
      const stopped = hookRefusalOf(err, 'authn.impersonation.start');
      return startOf(stopped ? await this.refuse(attempt, stopped.reason, stopped.data) : await this.failed(attempt, err));
    }
  }

  /** The impersonator's new session, or null when this is no live impersonation or the impersonator may not log in. */
  public async stop(session: SessionHandle, ctx: AuthnContext): Promise<SessionHandle | null> {
    const attempt: Attempt = { type: 'impersonation.end', ctx, who: {}, from: {} };
    try {
      const stored = await this.active(session);
      if (!stored) return await this.refuse(attempt, 'not_active');
      const impersonator = stored.facts.impersonator;
      attempt.who = { identity: refOf(stored.identity), ...(impersonator ? { actor: refOf(impersonator) } : {}) };
      attempt.from = handleOf(stored);
      if (!impersonator) return await this.refuse(attempt, 'not_impersonating');
      const live = this.live(stored, ctx);
      if ('ending' in live) return await this.end(ctx, stored, live.ending.type, live.ending.reason);
      const refused = await this.Status.refusal(refOf(impersonator));
      if (refused) return await this.end(ctx, stored, 'impersonation.end', `impersonator_${refused}`);

      const { actorCeiling } = live.block;
      // No role is stored as '', which narrows to no role as it did the actor's malformed value.
      const swap = (): Promise<SessionHandle | null> => this.swap(attempt, stored, refOf(impersonator), ownFacts(stored.facts), actorCeiling && [SessionKeys.ActiveRole.name, actorCeiling.roles?.[0] ?? '']);
      if (!this.Hooks.has('authn.impersonation.stop')) return await swap();
      // Not refusable: going back to one's own session ends a privilege, which a hook must not keep.
      return await this.Hooks.run('authn.impersonation.stop', { session: hookView(session), ctx: hookView(ctx) }, swap, { mutable: [], refusable: false });
    } catch (err) {
      return this.failed(attempt, err);
    }
  }

  /** Issues the session of `identity` with the data entry, and ends `stored`; null when another call ended `stored` first. */
  private async swap(attempt: Attempt, stored: Session, identity: IdentityRef, facts: AuthnFacts, entry?: readonly [name: string, value: unknown]): Promise<SessionHandle | null> {
    const issued = (attempt.issued = await this.Sessions.issue(identity, facts));
    if (entry) await this.Sessions.set(issued, ...entry);
    const now = await this.Sessions.restore(issued.id);
    if (!(await this.Sessions.revoke(stored.handle))) {
      await this.Sessions.revoke(issued);
      return this.refuse(attempt, 'revoked');
    }
    await this.Auditor.publishIn(attempt.ctx, { type: attempt.type, outcome: 'success', ...attempt.who, ...(now ? handleOf(now) : {}) });
    return issued;
  }

  private async refuse(attempt: Attempt, reason: string, data?: Readonly<Record<string, unknown>>): Promise<null> {
    await this.Auditor.publishIn(attempt.ctx, { type: attempt.type, outcome: 'failure', reason, ...attempt.who, ...attempt.from, ...(data ? { data } : {}) });
    return null;
  }

  /** A store or a hook threw, which refuses, or a blocking listener stopped the swap, which the caller answers with 503. */
  private async failed(attempt: Attempt, err: unknown): Promise<null> {
    if (attempt.issued) {
      // No client holds the session, which lives until it expires; the error that led here is answered as it is.
      await this.Sessions.revoke(attempt.issued).catch((revokeErr: unknown) => this.AuditLog.warn({ errorClass: errorClass(revokeErr) }, 'authn: a session issued by an impersonation that did not complete could not be revoked (${errorClass})'));
    }
    if (err instanceof AuthnListenerFailed) {
      await this.refuse(attempt, 'listener_failed');
      throw err;
    }
    return this.refuse(attempt, attempt.issued ? 'session_error' : 'store_error', { error: errorClass(err) });
  }

  private async startRefusal(stored: Session, target: IdentityRef, ctx: AuthnContext, reauth?: Credentials): Promise<Denial | null> {
    if (!this.Guard) return { reason: 'no_guard' };
    if (stored.facts.impersonator !== undefined) return { reason: 'nested' };
    if (beyondLifetime(stored.facts, ctx.now, this.MaxLifetimeMinutes)) return { reason: 'session_lifetime' };
    if (!isRef(target)) return { reason: 'invalid_target' };
    if (sameRef(stored.identity, target)) return { reason: 'self' };
    // Sessions are for users only (D12).
    if (target.type !== 'user') return { reason: 'non_user_target' };
    if (this.RequireMfa && stored.facts.assurance !== 'aal2') return { reason: 'mfa_required' };
    const actorRefused = await this.Status.refusal(stored.identity);
    if (actorRefused) return { reason: actorRefused };
    if (this.RequirePassword && !(await this.Fresh.check(stored.handle, { ...ctx, session: stored.handle, purpose: 'reauth' }, reauth))) {
      return { reason: 'not_fresh' };
    }
    const targetRefused = await this.Status.refusal(target);
    if (targetRefused) return { reason: `target_${targetRefused}` };
    return this.denial(refOf(stored.identity), actingFacts(stored.facts), refOf(target), stored.roleCeiling);
  }

  private async active(session: SessionHandle): Promise<Session | null> {
    const stored = await this.Sessions.restore(session.id);
    return stored?.handle.state === 'active' ? stored : null;
  }

  /** The block of a live impersonation, or why the impersonation is over whatever the stores say. */
  private live(stored: Session, ctx: AuthnContext): Live {
    const block = this.block(stored, ctx);
    if (block === null) return { ending: { type: 'impersonation.end', reason: 'invalid_block' } };
    if (ctx.now.getTime() - block.startedAt.getTime() >= TimeSpan.fromMinutes(this.MaxMinutes).totalMilliseconds) return { ending: { type: 'impersonation.expire', reason: 'max_minutes' } };
    if (beyondLifetime(stored.facts, ctx.now, this.MaxLifetimeMinutes)) return { ending: { type: 'impersonation.end', reason: 'session_lifetime' } };
    return { block };
  }

  /**
   * The block; without one (a session issued with an impersonator but no block) the authentication time as the start, which never comes after it,
   * and no actor ceiling. A block whose start or actor ceiling cannot be read, or whose start lies ahead or before the
   * authentication by more than the clock skew allowed between instances, is null: nothing honest writes one.
   */
  private block(stored: Session, ctx: AuthnContext): Block | null {
    const authenticated = stored.facts.authenticatedAt;
    if (!isValidDate(authenticated)) return null;
    const block = stored.impersonation;
    if (block === undefined) return { startedAt: authenticated };
    if (block === null) return null;
    const t = block.startedAt.getTime();
    const skewMs = this.ClockSkewSeconds * 1000;
    if (t > ctx.now.getTime() + skewMs || t < authenticated.getTime() - skewMs) return null;
    return { startedAt: block.startedAt, ...(block.actorRoles ? { actorCeiling: { roles: [...block.actorRoles] } } : {}) };
  }

  /** Why the guard, or its absence, refuses `actor`, narrowed by its role switch, impersonating `target` now; null when it consents. */
  private async denial(actor: IdentityRef, facts: AuthnFacts, target: IdentityRef, ceiling: Ceiling | undefined): Promise<Denial | null> {
    if (!this.Guard) return { reason: 'no_guard' };
    try {
      const principal = await this.Principals.principalOf(actor, facts, ceiling ? { ceiling } : {});
      const answer: unknown = await this.Guard.allowed(principal, target);
      if (isPlainObject(answer) && answer.ok === true) return null;
      return { reason: isPlainObject(answer) && isNonEmptyString(answer.code) ? answer.code : 'forbidden' };
    } catch (err) {
      return { reason: 'guard_error', data: { error: errorClass(err) } };
    }
  }

  private async end(ctx: AuthnContext, stored: Session, type: AuthnEventType, reason: string, data?: Readonly<Record<string, unknown>>): Promise<null> {
    await this.Sessions.revoke(stored.handle);
    const impersonator = stored.facts.impersonator;
    await this.Auditor.publishIn(ctx, { type, outcome: 'success', reason, identity: refOf(stored.identity), ...(impersonator ? { actor: refOf(impersonator) } : {}), ...handleOf(stored), ...(data ? { data } : {}) });
    return null;
  }
}
