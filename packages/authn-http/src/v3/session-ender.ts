import { Autoinject, LazyInject, PerChildInstance } from '@spinajs/di';
import { AuthnAudit } from '@spinajs/authn';
import { SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnContext, AuthnEvent, IdentityRef, PrincipalRef, Session } from '@spinajs/authn/contracts';
import { Hooks } from '@spinajs/hooks';
import { hookRefusalOf, runHookedAction } from '@spinajs/authn/hooks';
import { errorClassOf } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log';

import { AuthnLogoutExtension } from './logout-extension.js';
import '../hooks.js';

const refOf = ({ type, id }: IdentityRef): IdentityRef => ({ type, id });

const aboutOf = (session: Session): Pick<AuthnEvent, 'identity' | 'session'> => ({ identity: refOf(session.identity), ...(session.facts.sessionHandle ? { session: session.facts.sessionHandle } : {}) });

/**
 * Ends sessions for the routes: runs the hooks of the action, revokes and writes the audit entry, which SessionIssuer
 * does not. The refusal of a hook is audited here and thrown on, for the route to answer.
 */
@PerChildInstance()
export class SessionEnder {
  @Autoinject(SessionIssuer)
  protected Sessions!: SessionIssuer;

  @Autoinject(Hooks)
  protected Hooks!: Hooks;

  @LazyInject(AuthnAudit)
  protected Audit!: Promise<AuthnAudit>;

  @LazyInject(Array.ofType(AuthnLogoutExtension))
  protected LogoutExtensions!: Promise<AuthnLogoutExtension[]>;

  @Logger('authn-http')
  protected Log!: Log;

  /**
   * Ends `session`, pending ones included, as the `authn.logout` action, then tells every AuthnLogoutExtension. Answers
   * the first redirect one of them names.
   */
  public async logout(session: Session, ctx: AuthnContext, origin: string | undefined): Promise<string | undefined> {
    await this.refusable('authn.logout', ctx, { type: 'logout', ...aboutOf(session) }, () =>
      runHookedAction(this.Hooks, 'authn.logout', { session, ctx }, () => this.end(session, ctx, 'logout', 'logout'), { mutable: [] }),
    );
    return this.afterLogout(session, ctx, origin);
  }

  /** Ends the session the caller of a login route already holds. No hook is asked: a new login never keeps the old session. */
  public async replace(session: Session, ctx: AuthnContext): Promise<void> {
    await this.end(session, ctx, 'session.revoke', 'login');
  }

  /** Ends the session of `owner` with that one-way handle, as the `authn.sessions.revoke` action; false when it has none. */
  public async revokeOwn(owner: IdentityRef, handle: string, ctx: AuthnContext): Promise<boolean> {
    const ended = await this.revoking(owner, handle, ctx, async () => ((await this.Sessions.revokeHandle(owner, handle)) ? 1 : 0));
    if (ended === 0) return false;
    await this.publish(ctx, { type: 'session.revoke', outcome: 'success', reason: 'owner', identity: refOf(owner), session: handle });
    return true;
  }

  /** Ends every session of the identity of `session` but that one, as the `authn.sessions.revoke` action; the count. */
  public async revokeOthers(session: Session, ctx: AuthnContext): Promise<number> {
    const count = await this.revoking(session.identity, 'others', ctx, () => this.Sessions.revokeAll(session.identity, { except: session.handle }));
    await this.publish(ctx, { type: 'session.revoke', outcome: 'success', reason: 'owner_others', identity: refOf(session.identity), data: { count } });
    return count;
  }

  /** Ends every session of `target`, those where it impersonates included, for an admin whose `authn.admin.credentials` action runs around it; the count. */
  public async revokeAllOf(target: IdentityRef, actor: PrincipalRef, ctx: AuthnContext): Promise<number> {
    const count = await this.Sessions.revokeAll(target, { includeImpersonations: true });
    await this.publish(ctx, { type: 'session.revoke', outcome: 'success', reason: 'admin', identity: target, actor, data: { count } });
    return count;
  }

  /** An impersonation that ends gets `impersonation.end` too: AuthnImpersonationService audits only its own stop and expiry. */
  private async end(session: Session, ctx: AuthnContext, type: 'logout' | 'session.revoke', reason: string): Promise<void> {
    await this.Sessions.revoke(session.handle);
    const { impersonator } = session.facts;
    const body = { outcome: 'success' as const, reason, ...aboutOf(session), ...(impersonator ? { actor: refOf(impersonator) } : {}) };
    await this.publish(ctx, { type, ...body });
    if (impersonator) await this.publish(ctx, { type: 'impersonation.end', ...body });
  }

  /** A failing extension is logged and skipped: the session is already revoked, so the logout has happened. */
  private async afterLogout(session: Session, ctx: AuthnContext, origin: string | undefined): Promise<string | undefined> {
    let redirect: string | undefined;
    for (const ext of await this.LogoutExtensions) {
      try {
        const answer = await ext.afterLogout(session, ctx, origin);
        if (answer) redirect ||= answer.redirect;
      } catch (err) {
        this.Log.warn({ extension: ext.constructor.name, errorName: errorClassOf(err) }, 'authn-http: the logout extension ${extension} failed: ${errorName}');
      }
    }
    return redirect || undefined;
  }

  private revoking(owner: IdentityRef, handle: string, ctx: AuthnContext, revoke: () => Promise<number>): Promise<number> {
    return this.refusable('authn.sessions.revoke', ctx, { type: 'session.revoke', identity: refOf(owner) }, () =>
      runHookedAction(this.Hooks, 'authn.sessions.revoke', { subject: refOf(owner), handle, ctx }, revoke, { mutable: [] }),
    );
  }

  private async refusable<T>(action: 'authn.logout' | 'authn.sessions.revoke', ctx: AuthnContext, event: Pick<AuthnEvent, 'type' | 'identity' | 'session'>, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      const refusal = hookRefusalOf(err, action);
      if (refusal) await this.publish(ctx, { ...event, outcome: 'failure', reason: refusal.reason });
      throw err;
    }
  }

  private async publish(ctx: AuthnContext, event: Parameters<AuthnAudit['publishIn']>[1]): Promise<void> {
    await (await this.Audit).publishIn(ctx, event);
  }
}
