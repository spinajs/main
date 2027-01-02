import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Hooks } from '@spinajs/hooks';
import { isNonEmptyString, isPlainObject } from '@spinajs/util';

import { AuthnAudit } from '../audit/authn-audit.js';
import type { AuthnEventBody } from '../audit/authn-audit.js';
import type { AuthnContext } from '../contracts/credentials.js';
import { sameRef } from '../contracts/principal.js';
import type { AuthnFacts, Ceiling, Principal } from '../contracts/principal.js';
import { PrincipalFactory } from '../contracts/service.js';
import { SessionEnded, SessionIssuer } from '../contracts/session.js';
import type { SessionHandle } from '../contracts/session.js';
import { SessionKeys } from '../contracts/session-state.js';
import { hookRefusalOf } from '../hooks.js';
import { isRef } from '../support/guards.js';
import { fail } from './answers.js';
import type { Failure, MfaAbout, Success } from './answers.js';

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

/**
 * The principal of an authentication, of a token or key without a session too; the `authn.session.start` hooks of a new
 * active session; and the announcement of a session that was issued, pending or active, or raised by a second factor.
 */
@PerChildInstance()
export class AuthnSessionStart extends AsyncService {
  @Autoinject(SessionIssuer, { check: true })
  protected Sessions: SessionIssuer;

  @Autoinject(PrincipalFactory, { check: true })
  protected Principals: PrincipalFactory;

  @Autoinject(AuthnAudit)
  protected Auditor: AuthnAudit;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  public async principalOf(result: Success): Promise<Principal> {
    if (!isPlainObject(result) || result.status !== 'success' || !isRef(result.identity)) {
      throw new InvalidArgument('principalOf takes a success result');
    }
    let facts: AuthnFacts;
    if (result.session) {
      const stored = await this.Sessions.restore(result.session.id);
      if (!stored) throw new SessionEnded();
      if (stored.handle.state !== 'active' || !sameRef(stored.identity, result.identity)) {
        throw new InvalidOperation('principalOf: the session of this result is not active or belongs to another identity');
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

  /** The success of a live session that just moved to the id of `session`, with the facts as they are stored now; null when it has ended. */
  public async successOf(session: SessionHandle): Promise<(Success & { readonly session: SessionHandle }) | null> {
    const stored = await this.Sessions.restore(session.id);
    if (!stored) return null;
    const { authenticatedAt: _at, ...facts } = stored.facts;
    return { status: 'success', identity: stored.identity, facts, session };
  }

  /**
   * `authn.session.start` on the active session `result` has just issued; null when it may live on. A ceiling the hooks
   * set is stored as its ActiveRole. A refusal, a failed hook or a ceiling an ActiveRole cannot hold ends the session and
   * answers the failure of a wrong password, audited as `login`; any other error ends it and is rethrown.
   */
  public async runHooks(kind: 'login' | 'mfa', result: Success, ctx: AuthnContext, about: MfaAbout): Promise<Failure | null> {
    // Asked first, as the principal is read from the stores for the hooks only.
    if (!this.Hooks.has('authn.session.start')) return null;
    const session = result.session!;
    try {
      const principal = await this.principalOf(result);
      await this.Hooks.run('authn.session.start', { kind, session, principal, ctx }, (i) => this.storeStartCeiling(session, i.ceiling), { mutable: ['ceiling'] });
      return null;
    } catch (err) {
      await this.Sessions.revoke(session);
      const stopped = err instanceof UnheldCeiling ? { reason: 'hook_error', data: { failure: 'ceiling' } } : hookRefusalOf(err, 'authn.session.start');
      if (!stopped) throw err;
      await this.Auditor.publishIn(ctx, { type: 'login', outcome: 'failure', reason: stopped.reason, data: stopped.data, ...about });
      return fail('invalid_credentials');
    }
  }

  private async storeStartCeiling(session: SessionHandle, ceiling: unknown): Promise<Ceiling | undefined> {
    if (ceiling === undefined) return undefined;
    const role = activeRoleOf(ceiling);
    await this.Sessions.set(session, SessionKeys.ActiveRole.name, role);
    return { roles: role === '' ? [] : [role] };
  }

  /** Publishes what a session that was just issued or raised did, and revokes it when a blocking listener stops an event. */
  public announce(ctx: AuthnContext, session: SessionHandle, ...events: AuthnEventBody[]): Promise<void> {
    return this.Auditor.publishOrUndo(ctx, events, () => this.Sessions.revoke(session));
  }
}
