import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';
import { InvalidArgument, InvalidOperation, errorClassOf } from '@spinajs/exceptions';
import { Hooks } from '@spinajs/hooks';
import { Log, Logger } from '@spinajs/log-common';
import { isNonEmptyString, isPlainObject } from '@spinajs/util';

import { AuthnAudit } from '../audit/authn-audit.js';
import type { AuthnEventBody } from '../audit/authn-audit.js';
import type { AuthnContext } from '../contracts/credentials.js';
import { sameRef } from '../contracts/principal.js';
import type { AuthnFacts, Ceiling, Principal } from '../contracts/principal.js';
import { PrincipalFactory } from '../contracts/service.js';
import { SessionIssuer } from '../contracts/session.js';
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

  @Logger('authn-audit')
  protected AuditLog: Log;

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
      const { reason, data } = stopped;
      await this.Auditor.publishIn(ctx, { type: 'login', outcome: 'failure', reason, ...(data ? { data } : {}), ...about });
      return fail('invalid_credentials');
    }
  }

  private async storeStartCeiling(session: SessionHandle, ceiling: unknown): Promise<Ceiling | undefined> {
    if (ceiling === undefined) return undefined;
    const role = activeRoleOf(ceiling);
    await this.Sessions.set(session, SessionKeys.ActiveRole.name, role);
    return { roles: role === '' ? [] : [role] };
  }

  /**
   * Publishes what a session that was just issued or elevated did. Every event goes to the blocking listeners first;
   * the others hear any of them only when all were taken, so no webhook or queue event announces a login that did not
   * stand. When a blocking listener stops one, the session is revoked before the failure goes on: no session outlives
   * a login that could not be announced.
   */
  public async announce(ctx: AuthnContext, session: SessionHandle, ...events: AuthnEventBody[]): Promise<void> {
    let told = 0;
    const tells: (() => Promise<void>)[] = [];
    try {
      for (const e of events) {
        told++;
        tells.push(await this.Auditor.holdIn(ctx, e));
      }
    } catch (err) {
      // A failed revocation must not replace the 503: no client holds the session, which lives until it expires.
      await this.Sessions.revoke(session).catch((revokeErr: unknown) => this.AuditLog.warn({ errorClass: errorClassOf(revokeErr) }, 'authn: a session whose announcement was stopped could not be revoked (${errorClass})'));
      // Each event up to the stopped one again, as a failure: a listener that took an earlier one as a success learns
      // that it did not stand, and the refusal is recorded. A failure event is never stopped.
      for (const e of events.slice(0, told)) await this.Auditor.publishIn(ctx, { ...e, outcome: 'failure', reason: 'listener_failed' });
      throw err;
    }
    for (const tell of tells) await tell();
  }
}
