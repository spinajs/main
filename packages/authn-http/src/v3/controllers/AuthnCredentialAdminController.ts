import '@spinajs/authn/register-schema';
import { Autoinject, LazyInject } from '@spinajs/di';
import { BaseController, BasePath, Body, Del, Middleware, MountWhen, NoStore, Ok, Param, Policy, Post } from '@spinajs/http';
import { Hooks } from '@spinajs/hooks';
import { AuthnAudit } from '@spinajs/authn';
import { CREDENTIAL_ADMIN_REFUSALS, credentialAdminRuleRegistered, hookRefusalOf, runCredentialAdmin } from '@spinajs/authn/hooks';
import type { ActionName } from '@spinajs/hooks';
import { MfaEnrolmentService, PasswordService, SessionIssuer, TokenService } from '@spinajs/authn/contracts';
import type { AuthnContext, AuthnEventType, CredentialAdminAction, Credentials, IdentityRef, Principal, PrincipalRef } from '@spinajs/authn/contracts';

import { guardRefusal, invalidSendReset, targetNotFound } from '../../admin/fields.js';
import { AuthnPrincipal, FreshCredentials, RequestContext } from '../../args/authn.js';
import { AuthnAdminPasswordResetBody, USER_ID_PARAM } from '../../dto/credential-admin.js';
import { AuthnReauthPasswordBody } from '../../dto/reauth.js';
import { OnInvalidInput, byField, bySchema, unknownField } from '../../validation/answers.js';
import type { InputAnswer } from '../../validation/answers.js';
import { uniformFailure } from '../../validation/login.js';
import { Authenticated, NoImpersonationPolicy, NoTokenAuthPolicy } from '../index.js';
import { hookRefusedAnswer } from '../responses.js';
import '../../hooks.js';
import { AuthnSessionRateLimit } from '../../rate-limits.js';
import { RouteOn, mfaEnrolmentOn, registered } from '../../route-groups.js';

/** authn-local declares it, and is no dependency of this package. */
const PASSWORD_EXPIRE: string = 'authn.password.expire';

/** The event a refused admin action is audited as. */
const REFUSED_EVENT: ReadonlyMap<CredentialAdminAction, AuthnEventType> = new Map<CredentialAdminAction, AuthnEventType>([
  ['password-reset', 'password.change'],
  ['mfa-reset', 'mfa.disable'],
  ['sessions', 'session.revoke'],
  ['tokens', 'token.revoke'],
]);

/** The `:uuid` first (it is the last parameter, and route args are extracted from the last on): 404, as before. */
const refusedInput = (fields: Readonly<Record<string, InputAnswer>>): InputAnswer => bySchema(USER_ID_PARAM.$id, targetNotFound, byField({ reauthPassword: uniformFailure, ...fields }, unknownField));

/**
 * Credential admin of another user (design §22.7, §22.8, §22.11; A25, SR-10). Off (404) while no CredentialAdminRule is
 * registered (users registers AuthzCredentialAdminRule), and each route while its own service is off. Every route
 * needs a full session of the admin: a token or key caller gets 403 `session_required`, an impersonation 403
 * `impersonating`, an anonymous caller or a pending session 401. Then the input: the `:uuid` (404 `not_found` unless a
 * uuid) and the body (400 `invalid_send_reset`, `invalid_field`; a reauthPassword that is no string the login failure
 * body). Then, in this order: fresh auth (a login within authn.freshAuth.maxAgeSeconds or the admin's password in
 * `reauthPassword`; 403 `fresh_auth_required`, or `fresh_mfa_required` under authn.freshAuth.requireMfa, a wrong or
 * throttled password the login failure body without Retry-After), then the `authn.admin.credentials` action: the
 * CredentialAdminRule, its first before hook (403 `forbidden`, `protected_role` or `escalation`, 404 `not_found`), the
 * other hooks (403 `action_refused` with the hook's code), and only then the effect, so a refused call changes nothing.
 * Every answer the routes build carries no-store and no secret. The admin is the audit actor.
 * @tags Authentication
 */
@BasePath({ config: 'authn.http.admin.basePath', default: 'authn/admin/users' })
@Middleware(NoStore)
// Without a rule nobody can tell who may administer whom.
@MountWhen(credentialAdminRuleRegistered)
export class AuthnCredentialAdminController extends BaseController {
  @LazyInject(PasswordService)
  protected Passwords!: Promise<PasswordService>;

  @Autoinject(SessionIssuer)
  protected Sessions!: SessionIssuer;

  @LazyInject(MfaEnrolmentService)
  protected MfaEnrolment!: Promise<MfaEnrolmentService>;

  @LazyInject(TokenService)
  protected Tokens!: Promise<TokenService>;

  @Autoinject(Hooks)
  protected Hooks!: Hooks;

  @LazyInject(AuthnAudit)
  protected Audit!: Promise<AuthnAudit>;

  /**
   * Reset a user's password
   * Body `{ sendReset?, reauthPassword? }`. The current password stops working at once; every session of the user ends,
   * those where it impersonates included, and with authn.local.reset.revokeTokens every token. With `sendReset`
   * (default true) the owner gets a reset mail; the secret is never in this answer. Answers
   * `{ expired: true, resetMailRequested }`. `resetMailRequested` echoes `sendReset` only: the password service decides
   * whether a mail goes out (none without a PasswordMailer or for a user it finds not eligible). 400
   * `invalid_send_reset` for a `sendReset` that is not a boolean.
   * @returns {AuthnPasswordResetAdminAnswer} The password is expired
   * @response 400 {AuthnError} invalid_send_reset
   * @security cookieAuth
   */
  @Post(':uuid/password-reset')
  @AuthnSessionRateLimit('adminPasswordReset')
  @Policy([RouteOn, Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy], registered(PasswordService))
  @OnInvalidInput(refusedInput({ sendReset: invalidSendReset }))
  public async passwordReset(@Body({ sensitive: ['reauthPassword'] }) body: AuthnAdminPasswordResetBody, @AuthnPrincipal() principal: Principal, @RequestContext('request') ctx: AuthnContext, @FreshCredentials() _credentials: Credentials | undefined, @Param(USER_ID_PARAM) uuid: string) {
    const sendReset = (body as AuthnAdminPasswordResetBody | null)?.sendReset ?? true;
    return this.effect(principal, uuid, ctx, 'password-reset', async (target, actor) => {
      await (await this.Passwords).expire(target, { cause: 'admin', actor, sendReset }, ctx);
      return { expired: true, resetMailRequested: sendReset };
    });
  }

  /**
   * Reset a user's TOTP
   * Removes the enrolment, confirmed or begun, and its recovery codes; the owner enrols again. Answers `{ reset }`, false
   * when there was nothing to remove. Never a secret. 404 while the MFA enrolment routes are off.
   * @returns {AuthnMfaResetAnswer} Whether there was an enrolment to remove
   * @security cookieAuth
   */
  @Post(':uuid/mfa-reset')
  @AuthnSessionRateLimit('adminCredentials')
  @Policy([RouteOn, Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy], mfaEnrolmentOn)
  @OnInvalidInput(refusedInput({}))
  public async mfaReset(@Body({ sensitive: ['reauthPassword'] }) _body: AuthnReauthPasswordBody, @AuthnPrincipal() principal: Principal, @RequestContext('request') ctx: AuthnContext, @FreshCredentials() _credentials: Credentials | undefined, @Param(USER_ID_PARAM) uuid: string) {
    return this.effect(principal, uuid, ctx, 'mfa-reset', async (target, actor) => {
      const { reset } = await (await this.MfaEnrolment).adminReset(actor, target, ctx);
      return { reset };
    });
  }

  /**
   * End a user's sessions
   * Every session of the user, those where it impersonates included. Answers `{ revoked }`, the count.
   * @returns {AuthnRevokedCount} The count of ended sessions
   * @security cookieAuth
   */
  @Del(':uuid/sessions')
  @AuthnSessionRateLimit('adminCredentials')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  @OnInvalidInput(refusedInput({}))
  public async sessions(@Body({ sensitive: ['reauthPassword'] }) _body: AuthnReauthPasswordBody, @AuthnPrincipal() principal: Principal, @RequestContext('request') ctx: AuthnContext, @FreshCredentials() _credentials: Credentials | undefined, @Param(USER_ID_PARAM) uuid: string) {
    return this.effect(principal, uuid, ctx, 'sessions', async (target, actor) => {
      const revoked = await this.Sessions.revokeAll(target, { includeImpersonations: true });
      // SessionIssuer audits nothing.
      await (await this.Audit).publishIn(ctx, { type: 'session.revoke', outcome: 'success', reason: 'admin', identity: target, actor, data: { count: revoked } });
      return { revoked };
    });
  }

  /**
   * Revoke a user's tokens
   * Every API and agent token of the user. Answers `{ revoked }`, the count.
   * @returns {AuthnRevokedCount} The count of revoked tokens
   * @security cookieAuth
   */
  @Del(':uuid/tokens')
  @AuthnSessionRateLimit('adminCredentials')
  @Policy([RouteOn, Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy], registered(TokenService))
  @OnInvalidInput(refusedInput({}))
  public async tokens(@Body({ sensitive: ['reauthPassword'] }) _body: AuthnReauthPasswordBody, @AuthnPrincipal() principal: Principal, @RequestContext('request') ctx: AuthnContext, @FreshCredentials() _credentials: Credentials | undefined, @Param(USER_ID_PARAM) uuid: string) {
    return this.effect(principal, uuid, ctx, 'tokens', async (target, actor) => {
      const revoked = await (await this.Tokens).revokeAllFor(target, ctx, { actor });
      return { revoked };
    });
  }

  /**
   * The effect, as the `authn.admin.credentials` action: its answer body; the rule's refusal (its codes are not audited,
   * as no guard refusal ever was); or 403 `{ code }` for another hook's refusal, also one of an action the effect runs
   * (an `authn.password.expire` hook).
   */
  protected async effect(principal: Principal, uuid: string, ctx: AuthnContext, action: CredentialAdminAction, run: (target: IdentityRef, actor: PrincipalRef) => Promise<Readonly<Record<string, unknown>>>) {
    const target: IdentityRef = { type: 'user', id: uuid };
    const actor: PrincipalRef = { type: principal.type, id: principal.id };
    try {
      return new Ok(await runCredentialAdmin(this.Hooks, { actor: principal, target, action }, () => run(target, actor)));
    } catch (err) {
      const own = hookRefusalOf(err, 'authn.admin.credentials');
      if (own && CREDENTIAL_ADMIN_REFUSALS.has(own.code)) return guardRefusal(own.code);
      // The expiry audits its own refusal.
      const refusal = own ?? hookRefusalOf(err, PASSWORD_EXPIRE as ActionName);
      if (!refusal) throw err;
      if (own) await (await this.Audit).publishIn(ctx, { type: REFUSED_EVENT.get(action) ?? 'session.revoke', outcome: 'failure', reason: refusal.reason, identity: target, actor, data: { action } });
      return hookRefusedAnswer(refusal.code);
    }
  }
}
