import { Config } from '@spinajs/configuration';
import '@spinajs/authn/register-schema';
import { Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { BaseController, BasePath, Body, Get, MountWhen, Ok, Policy, Post } from '@spinajs/http';
import { MfaEnrolmentService } from '@spinajs/authn/contracts';
import type { Session } from '@spinajs/authn/contracts';

import { ClientContext } from '../../args/authn.js';
import { AuthnMfaCodeBody } from '../../dto/mfa.js';
import { AuthnMfaDisableBody } from '../../dto/mfa-enrolment.js';
import { AuthnReauthPasswordBody } from '../../dto/reauth.js';
import { reauthOf, totpRefusal } from '../../mfa/fields.js';
import { unauthenticated } from '../../policies/v3/errors.js';
import { assertRequiredMfa } from '../../policies/v3/fresh-auth.js';
import { mfaPolicyOf } from '../../policies/v3/mfa.js';
import { activeSessionOf } from '../../policies/v3/principal.js';
import { OnInvalidInput, byField, unknownField } from '../../validation/answers.js';
import { uniformFailure } from '../../validation/login.js';
import type { AuthnClientContext } from '../client.js';
import { Authenticated, NoImpersonationPolicy, NoTokenAuthPolicy, PendingMfaEnrolment } from '../index.js';
import { NO_STORE, refusedByHook } from '../responses.js';
import { contextOf } from '../context.js';
import { AuthnSessionRateLimit, pendingSessionKey } from '../../rate-limits.js';
import { mfaEnrolmentOn } from '../../route-groups.js';

/**
 * The owner's TOTP enrolment over the MfaEnrolmentService, authn-totp's TotpService (design §22.8, §22.11; A09, A10,
 * A13). Off (404) unless one is registered and login asks for its step (`mfaEnrolmentOn`: authn.mfa.steps lists
 * authn-totp's TotpMfaStep, that class, not a subclass, and authn.mfa.encryptionKey is set). Every route acts on the
 * identity of the caller's own session: a token or key caller gets 403 `session_required`, an impersonation 403
 * `impersonating` (a factor enrolled there would lock the owner out).
 * Begin and confirm also take a pending session that the MFA policy forces to enrol, while its identity is enrolled in
 * no step; every other route needs a full login.
 *
 * Begin, disable and recovery-codes need fresh auth: a login within authn.freshAuth.maxAgeSeconds or the account
 * password in `reauthPassword`, which TotpService verifies for that request only. A stale session without it gets 403
 * `fresh_auth_required`; a wrong password, a wrong code, or a missing or over-long one the login failure body (A02),
 * with Retry-After only when the mfa throttle refused the code. Begin, confirm and recovery-codes answer a caller
 * enrolled in a step without a second factor within the same age 403 `fresh_mfa_required` before they read the password
 * or the code: POST /auth/mfa/step-up, then again. Disable takes a code itself. Enrolment state conflicts answer 409 `mfa_enrolled`,
 * `mfa_not_begun` or `mfa_not_enrolled`. A body with a field the route does not take answers 400 `invalid_field`; a
 * `code` or `reauthPassword` that is no string, or a code over the cap, the login failure body. An action hook of the
 * MfaEnrolmentService that refuses answers 403 `action_refused` with `code`. No route rotates the session id (A07 lists
 * none of them).
 * @tags Authentication
 */
@BasePath('user')
@MountWhen(mfaEnrolmentOn)
export class AuthnMfaEnrolmentController extends BaseController {
  @Autoinject(Container)
  protected Container!: IContainer;

  @Autoinject(MfaEnrolmentService, { optional: true })
  protected MfaEnrolment: MfaEnrolmentService | undefined;

  @Config('authn.mfa.policy.service')
  protected MfaPolicyService: string;

  /**
   * MFA status
   * `{ steps: [{ name, enrolled }] }` for each step of authn.mfa.steps; a begun but unconfirmed enrolment is not
   * enrolled. Never a secret.
   * @returns {AuthnMfaStatus} Each configured step and whether the caller is enrolled in it
   * @security cookieAuth
   */
  @Get('mfa')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  public async status(@ClientContext() client: AuthnClientContext) {
    const session = activeSessionOf(client);
    const steps = [];
    for (const step of (await (await mfaPolicyOf(this.Container, this.MfaPolicyService)).steps()).values()) steps.push({ name: step.name, enrolled: await step.enrolled(session.identity) });
    return new Ok({ steps }, { Headers: [NO_STORE] });
  }

  /**
   * Begin a TOTP enrolment
   * Body `{ reauthPassword? }`. Answers `{ provisioning }`, the otpauth URI, once; a later begin replaces a begun
   * enrolment with a new secret.
   * @returns {AuthnMfaProvisioning} The otpauth URI
   * @response 401 {AuthnUnauthorized} No session, or the inline password or code failed (the login failure body)
   * @response 403 {AuthnError} fresh_auth_required, fresh_mfa_required, enrolment_closed, session_required, impersonating or action_refused (with `code`) when an action hook refuses
   * @response 409 {AuthnError} mfa_enrolled
   * @security cookieAuth
   */
  @Post('mfa')
  // A pending session the MFA policy forces to enrol has no principal: count the session, not the shared address.
  @AuthnSessionRateLimit('mfaEnrolment', { key: pendingSessionKey })
  // The groups are ORed. A caller who passes neither hears the group that authenticated it: an enrolled pending session
  // gets PendingMfaEnrolment's 403 enrolment_closed, an anonymous caller the 401.
  @Policy(PendingMfaEnrolment)
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  @OnInvalidInput(byField({ reauthPassword: uniformFailure }, unknownField))
  public async begin(@Body({ sensitive: ['reauthPassword'] }) body: AuthnReauthPasswordBody, @ClientContext() client: AuthnClientContext) {
    const session = enrollingSession(client);
    await assertRequiredMfa(this.Container, session);
    const reauth = await reauthOf(this.Container, client, session, (body as AuthnReauthPasswordBody | null)?.reauthPassword);
    if ('answer' in reauth) return reauth.answer;
    let result: Awaited<ReturnType<MfaEnrolmentService['begin']>>;
    try {
      result = await this.MfaEnrolment!.begin(session.handle, contextOf(client, 'reauth', session.handle), reauth.credentials);
    } catch (err) {
      return refusedByHook(err, 'authn.mfa.enrol.begin');
    }
    if (!result.ok) return totpRefusal(result.code, { reauthTried: reauth.credentials !== undefined });
    return new Ok({ provisioning: result.provisioning }, { Headers: [NO_STORE] });
  }

  /**
   * Confirm the TOTP enrolment
   * Body `{ code }`: a code of the begun secret. Answers `{ recoveryCodes }` once; each is single use. A caller enrolled
   * in another step needs a recent second factor.
   * @returns {AuthnRecoveryCodes} The recovery codes, shown once
   * @response 401 {AuthnUnauthorized} No session, or the inline password or code failed (the login failure body)
   * @response 403 {AuthnError} fresh_mfa_required, enrolment_closed, session_required, impersonating or action_refused (with `code`) when an action hook refuses
   * @response 409 {AuthnError} mfa_enrolled or mfa_not_begun
   * @security cookieAuth
   */
  @Post('mfa/confirm')
  @AuthnSessionRateLimit('mfaEnrolment', { key: pendingSessionKey })
  @Policy(PendingMfaEnrolment)
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  @OnInvalidInput(byField({ code: uniformFailure }, unknownField))
  public async confirm(@Body({ required: true }) body: AuthnMfaCodeBody, @ClientContext() client: AuthnClientContext) {
    const session = enrollingSession(client);
    await assertRequiredMfa(this.Container, session);
    let result: Awaited<ReturnType<MfaEnrolmentService['confirm']>>;
    try {
      result = await this.MfaEnrolment!.confirm(session.handle, body.code, contextOf(client, 'reauth', session.handle));
    } catch (err) {
      return refusedByHook(err, 'authn.mfa.enrol.confirm');
    }
    if (!result.ok) return totpRefusal(result.code, { reauthTried: false, retryAfterSeconds: result.retryAfterSeconds });
    return new Ok({ recoveryCodes: [...result.recoveryCodes] }, { Headers: [NO_STORE] });
  }

  /**
   * Disable TOTP
   * Body `{ code, reauthPassword? }`: a TOTP code or a recovery code. Removes the secret and the recovery codes.
   * @response 401 {AuthnUnauthorized} No session, or the inline password or code failed (the login failure body)
   * @response 403 {AuthnError} fresh_auth_required, session_required, impersonating or action_refused (with `code`) when an action hook refuses
   * @response 409 {AuthnError} mfa_not_enrolled
   * @security cookieAuth
   */
  @Post('mfa/disable')
  @AuthnSessionRateLimit('mfaEnrolment')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  @OnInvalidInput(byField({ reauthPassword: uniformFailure, code: uniformFailure }, unknownField))
  public async disable(@Body({ required: true, sensitive: ['reauthPassword'] }) body: AuthnMfaDisableBody, @ClientContext() client: AuthnClientContext) {
    const session = activeSessionOf(client);
    const reauth = await reauthOf(this.Container, client, session, body.reauthPassword);
    if ('answer' in reauth) return reauth.answer;
    let result: Awaited<ReturnType<MfaEnrolmentService['disable']>>;
    try {
      result = await this.MfaEnrolment!.disable(session.handle, body.code, contextOf(client, 'reauth', session.handle), reauth.credentials);
    } catch (err) {
      return refusedByHook(err, 'authn.mfa.disable');
    }
    if (!result.ok) return totpRefusal(result.code, { reauthTried: reauth.credentials !== undefined, retryAfterSeconds: result.retryAfterSeconds });
    return new Ok(null, { Headers: [NO_STORE] });
  }

  /**
   * New recovery codes
   * Body `{ reauthPassword? }`. Answers `{ recoveryCodes }` once and voids every older code.
   * @returns {AuthnRecoveryCodes} New recovery codes, shown once
   * @response 401 {AuthnUnauthorized} No session, or the inline password or code failed (the login failure body)
   * @response 403 {AuthnError} fresh_auth_required, fresh_mfa_required, session_required, impersonating or action_refused (with `code`) when an action hook refuses
   * @response 409 {AuthnError} mfa_not_enrolled
   * @security cookieAuth
   */
  @Post('mfa/recovery-codes')
  @AuthnSessionRateLimit('mfaEnrolment')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  @OnInvalidInput(byField({ reauthPassword: uniformFailure }, unknownField))
  public async recoveryCodes(@Body({ sensitive: ['reauthPassword'] }) body: AuthnReauthPasswordBody, @ClientContext() client: AuthnClientContext) {
    const session = activeSessionOf(client);
    await assertRequiredMfa(this.Container, session);
    const reauth = await reauthOf(this.Container, client, session, (body as AuthnReauthPasswordBody | null)?.reauthPassword);
    if ('answer' in reauth) return reauth.answer;
    let result: Awaited<ReturnType<MfaEnrolmentService['regenerateRecoveryCodes']>>;
    try {
      result = await this.MfaEnrolment!.regenerateRecoveryCodes(session.handle, contextOf(client, 'reauth', session.handle), reauth.credentials);
    } catch (err) {
      return refusedByHook(err, 'authn.mfa.recovery.regenerate');
    }
    if (!result.ok) return totpRefusal(result.code, { reauthTried: reauth.credentials !== undefined });
    return new Ok({ recoveryCodes: [...result.recoveryCodes] }, { Headers: [NO_STORE] });
  }
}

/** The caller's session, active or pending; the policies have chosen which. */
function enrollingSession(client: AuthnClientContext): Session {
  const session = client.session;
  if (!session) throw unauthenticated('this route needs a session');
  return session;
}
