import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Hooks } from '@spinajs/hooks';

import { AuthnAudit } from '../audit/authn-audit.js';
import type { AuthnContext } from '../contracts/credentials.js';
import { RoleSource } from '../contracts/hooks.js';
import type { Principal } from '../contracts/principal.js';
import { PrincipalFactory } from '../contracts/service.js';
import { SessionIssuer } from '../contracts/session.js';
import type { SessionHandle } from '../contracts/session.js';
import { SessionKeys } from '../contracts/session-state.js';
import type { Session } from '../contracts/session-state.js';
import { FreshAuthCheck } from '../freshauth/fresh-auth-check.js';
import type { FreshAuthCode } from '../freshauth/fresh-auth-check.js';
import { hookRefusalOf, runHookedAction } from '../hooks.js';

export interface HeldRole {
  readonly role: string;
  readonly requirePassword: boolean;
}

/** `hook` is the code of the `authn.role.switch` hook that refused. */
export type RoleSwitchResult = { readonly ok: true; readonly session: SessionHandle; readonly principal: Principal } | { readonly ok: false; readonly code: FreshAuthCode | 'impersonating' | 'role_not_held' | 'session_ended' } | { readonly ok: false; readonly code: 'action_refused'; readonly hook: string };

/** Only the session issuer says that a session ended; an InvalidOperation of an application's service is a fault. */
class SessionEnded extends InvalidOperation {}

/** The role switch (A26, D14): a session narrows its principal to one role its identity holds. */
@PerChildInstance()
export class AuthnRoleSwitchService extends AsyncService {
  @Autoinject(SessionIssuer, { check: true })
  protected Sessions: SessionIssuer;

  @Autoinject(PrincipalFactory, { check: true })
  protected Principals: PrincipalFactory;

  @Autoinject(RoleSource, { check: true })
  protected Roles: RoleSource;

  @Autoinject(FreshAuthCheck)
  protected Fresh: FreshAuthCheck;

  @Autoinject(AuthnAudit)
  protected Auditor: AuthnAudit;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  /** The roles of the session's identity without the current narrowing, so a narrowed session can switch back. */
  public async held(session: Session): Promise<HeldRole[]> {
    const roles = await this.Roles.rolesOf(await this.Principals.principalOf(session.identity, session.facts, {}));
    return roles.map(({ role, requirePassword }) => ({ role, requirePassword }));
  }

  /**
   * Narrows `session` to `role` under a new session id; the old id is gone. `password` is what the user sent, looked at
   * only for a held role that needs a recent login. `session_ended`: the session ended meanwhile.
   */
  public async switchTo(session: Session, role: string, password: unknown, ctx: AuthnContext): Promise<RoleSwitchResult> {
    if (session.handle.state !== 'active') return { ok: false, code: 'session_required' };
    if (session.facts.impersonator !== undefined) return { ok: false, code: 'impersonating' };
    const entry = (await this.held(session)).find((r) => r.role === role);
    if (!entry) return { ok: false, code: 'role_not_held' };
    // Anything but an explicit false asks for the password.
    if (entry.requirePassword !== false) {
      const fresh = await this.Fresh.confirm(session, password, ctx);
      if (!fresh.ok) return fresh;
    }
    try {
      const switched = await runHookedAction(this.Hooks, 'authn.role.switch', { session, role, ctx }, () => this.rotate(session, role), { mutable: [], output: (r) => r.principal });
      return { ok: true, ...switched };
    } catch (err) {
      if (err instanceof SessionEnded) return { ok: false, code: 'session_ended' };
      const refusal = hookRefusalOf(err, 'authn.role.switch');
      if (!refusal) throw err;
      const { sessionHandle } = session.facts;
      await this.Auditor.publishIn(ctx, { type: 'role.switch', outcome: 'failure', reason: refusal.reason, identity: { type: session.identity.type, id: session.identity.id }, ...(sessionHandle ? { session: sessionHandle } : {}) });
      return { ok: false, code: 'action_refused', hook: refusal.code };
    }
  }

  private async rotate(session: Session, role: string): Promise<{ session: SessionHandle; principal: Principal }> {
    let next: SessionHandle;
    try {
      next = await this.Sessions.rotate(session.handle);
      await this.Sessions.set(next, SessionKeys.ActiveRole.name, role);
    } catch (err) {
      throw err instanceof InvalidOperation ? new SessionEnded(err.message) : err;
    }
    const now = await this.Sessions.restore(next.id);
    if (!now) throw new SessionEnded('authn: the session ended during a role switch');
    return { session: next, principal: await this.Principals.principalOf(now.identity, now.facts, { ceiling: { roles: [role] } }) };
  }
}
