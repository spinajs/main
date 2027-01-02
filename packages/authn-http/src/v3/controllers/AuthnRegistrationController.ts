import { Config } from '@spinajs/configuration';
import '../../register-schema.js';
import { Autoinject, LazyInject } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { BaseController, BasePath, Body, BotCheck, HTTP_STATUS_CODE, Middleware, MountWhen, NoStore, Ok, Policy, Post } from '@spinajs/http';
import { AuthnThrottle, IdentityRegistrar, ipKey, ipv6PrefixOf } from '@spinajs/authn/contracts';
import type { AuthnContext } from '@spinajs/authn/contracts';

import { RequestContext } from '../../args/authn.js';
import { AuthnRegistrationBody, IDENTIFIER_CAP } from '../../dto/registration.js';
import { newPasswordRefused, passwordMismatch, passwordRejected } from '../../password/answers.js';
import { IpThrottle } from '../../middleware/ip-throttle.js';
import { AuthnRateLimit } from '../../rate-limits.js';
import { RouteOn, registered } from '../../route-groups.js';
import { OnInvalidInput, byField, invalid, unknownField } from '../../validation/answers.js';
import { hookRefused, malformed } from '../../policies/v3/errors.js';
import { throttled } from '../responses.js';
import { SelfRegistration } from '../registration.js';
// Registers the mails of a registration, an after hook on authn.registration.
import '../registration-mail-hook.js';

const registerThrottled = throttled('too many registrations, try again later');

/**
 * Self-service registration over the IdentityRegistrar contract (FEAT-4, A35). Off (404) while none is registered, or the
 * registered one is switched off (`users.registration.enabled`).
 * @tags Authentication
 */
@BasePath('/')
@Middleware(NoStore)
@MountWhen(registered(IdentityRegistrar))
// Its factory reads users.registration.enabled on each resolve; the value may change at runtime or differ per tenant.
@Policy(RouteOn, async (container: IContainer) => !!(await container.resolve(IdentityRegistrar)))
export class AuthnRegistrationController extends BaseController {
  @LazyInject(AuthnThrottle)
  protected Throttle!: Promise<AuthnThrottle>;

  @Autoinject(SelfRegistration)
  protected Registration!: SelfRegistration;

  @Config('authn.throttle.ipv6Prefix')
  protected ThrottleIpv6Prefix: unknown;

  @Config('http.throttle.ipv6Prefix')
  protected HttpIpv6Prefix: unknown;

  /**
   * Register
   * Body `{ login, email, password, confirmPassword? }`. Answers 202 `{ status: 'accepted' }` whether the account is new or
   * the address is taken, so it tells a stranger nothing about who has an account. RegistrationMailHook, an
   * `authn.registration` after hook, sends a new account a verification mail and the owner of a taken address an
   * account-exists mail (`authn.http.registration.notifyExisting`). A
   * password that breaks the policy answers 400 `password_rejected` with its violations: they depend on the input only. 429
   * with Retry-After when throttled (the `register` flow, per address and per client ip). An `authn.registration` hook
   * may change `login` and `email` (checked again against the policy, then by the registrar) or refuse: 400
   * `action_refused` with `code`.
   * @response 202 {AuthnRegistrationAnswer} Always { status: 'accepted' }
   * @response 400 {AuthnError} invalid_login, invalid_email, invalid_password, password_mismatch, password_rejected, invalid_field, invalid_registration or action_refused
   * @security []
   */
  @Post('auth/register')
  @AuthnRateLimit('register', registerThrottled)
  @BotCheck('register')
  @IpThrottle('register', registerThrottled)
  @OnInvalidInput(
    byField(
      {
        login: invalid('invalid_login', `login must be a non-empty string of at most ${IDENTIFIER_CAP} characters`),
        email: invalid('invalid_email', 'email must be an email address'),
        password: newPasswordRefused,
        confirmPassword: passwordMismatch,
      },
      unknownField,
    ),
  )
  public async register(@Body({ required: true }) body: AuthnRegistrationBody, @RequestContext('request', { session: false }) ctx: AuthnContext) {
    const { login, email, password } = body;

    const gate = await (await this.Throttle).attempt([{ kind: 'account', value: `register:${email.trim().toLowerCase()}` }, ipKey(ctx, ipv6PrefixOf(this.ThrottleIpv6Prefix, this.HttpIpv6Prefix)) ?? { kind: 'ip', value: 'unknown' }], 'register', ctx);
    if (!gate.allowed) return registerThrottled(gate.retryAfterSeconds);

    const answer = await this.Registration.register({ login, email, password }, ctx);
    switch (answer.status) {
      case 'password_rejected':
        throw passwordRejected(answer.violations);
      case 'refused':
        throw hookRefused(answer.code, 400);
      case 'invalid':
        throw malformed('invalid_registration', 'the registration was refused', answer.field ? { field: answer.field } : {});
      default:
        // One answer for a new and a taken address.
        return new Ok({ status: 'accepted' }, { StatusCode: HTTP_STATUS_CODE.ACCEPTED });
    }
  }
}
