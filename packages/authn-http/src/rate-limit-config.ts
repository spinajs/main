import type { RateLimitDefault } from '@spinajs/http';

const perAddress = (limit: number, windowSeconds: number): Readonly<RateLimitDefault> => Object.freeze({ limit, windowSeconds, by: 'ip' });
const perPrincipal = (limit: number, windowSeconds: number): Readonly<RateLimitDefault> => Object.freeze({ limit, windowSeconds, by: 'principal' });

/**
 * The fixed-window limit each authn route ships with; `authn.http.rateLimit.<name>` overrides it, `false` there takes it
 * off the route. An address is an IPv6 network per `http.throttle.ipv6Prefix`. The MFA routes count a pending session by
 * its own key, or by the address when there is no such key (no session, no `http.cookie.secret`). The principal is,
 * while an admin impersonates a user, that user, so an impersonator spends the user's budget.
 */
export const AUTHN_HTTP_RATE_LIMITS = Object.freeze({
  login: perAddress(30, 60),
  codeLogin: perAddress(30, 60),
  keysLogin: perAddress(30, 60),
  passkeysLogin: perAddress(30, 60),
  keysChallenge: perAddress(30, 60),
  passkeysChallenge: perAddress(30, 60),
  codeRequest: perAddress(10, 600),
  passwordResetRequest: perAddress(10, 600),
  passwordReset: perAddress(10, 600),
  verify: perAddress(20, 600),
  register: perAddress(10, 3600),
  mfaVerify: perAddress(10, 300),
  mfaChallenge: perPrincipal(5, 600),
  mfaStepUp: perPrincipal(10, 300),
  reauth: perPrincipal(10, 300),
  activeRole: perPrincipal(20, 60),
  impersonate: perPrincipal(10, 600),
  passwordChange: perPrincipal(10, 600),
  verifyRequest: perPrincipal(5, 3600),
  tokens: perPrincipal(20, 600),
  keys: perPrincipal(20, 600),
  passkeys: perPrincipal(20, 600),
  mfaEnrolment: perPrincipal(10, 600),
  adminPasswordReset: perPrincipal(30, 600),
  adminCredentials: perPrincipal(60, 600),
});

export type AuthnHttpRateLimitName = keyof typeof AUTHN_HTTP_RATE_LIMITS;

export const AUTHN_HTTP_RATE_LIMITED_ROUTES: Readonly<Record<AuthnHttpRateLimitName, string>> = Object.freeze({
  login: 'POST /auth/login',
  codeLogin: 'POST /auth/code/login',
  keysLogin: 'POST /auth/keys/login',
  passkeysLogin: 'POST /auth/passkeys/login',
  keysChallenge: 'POST /auth/keys/challenge',
  passkeysChallenge: 'POST /auth/passkeys/challenge',
  codeRequest: 'POST /auth/code/request',
  passwordResetRequest: 'POST /auth/password/reset-request',
  passwordReset: 'POST /auth/password/reset',
  verify: 'POST /auth/verify',
  register: 'POST /auth/register',
  mfaVerify: 'POST /auth/mfa/verify and POST /auth/mfa/recovery',
  mfaChallenge: 'POST /auth/mfa/challenge',
  mfaStepUp: 'POST /auth/mfa/step-up',
  reauth: 'POST /auth/reauth',
  activeRole: 'POST /auth/active-role',
  impersonate: 'POST /auth/impersonate',
  passwordChange: 'PATCH /user/password',
  verifyRequest: 'POST /auth/verify/request',
  tokens: 'POST /user/tokens and POST /user/tokens/:uuid/rotate',
  keys: 'POST /user/keys',
  passkeys: 'POST /user/passkeys/options and POST /user/passkeys',
  mfaEnrolment: 'POST /user/mfa, /user/mfa/confirm, /user/mfa/disable and /user/mfa/recovery-codes',
  adminPasswordReset: 'POST {admin}/:uuid/password-reset',
  adminCredentials: 'POST {admin}/:uuid/mfa-reset, DELETE {admin}/:uuid/sessions and DELETE {admin}/:uuid/tokens',
});
