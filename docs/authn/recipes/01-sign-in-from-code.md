# Sign a user in from code

Call `AuthnService` yourself when the login does not arrive through `POST /auth/login`: a CLI command, a WebSocket handshake, a GraphQL mutation or an integration test. You get the same throttle, MFA policy, session and audit as the HTTP route, and one failure answer that never tells whether the account exists.

## When to use

- A transport other than the HTTP routes of `@spinajs/authn-http` must log users in.
- An operator tool or a test needs a real session and `Principal` for a user.
- You want to see what the login route does before you write your own.

## What you need

- Packages: `@spinajs/authn`, a strategy package (`@spinajs/authn-local` for passwords), `@spinajs/users` (`IdentityStore`, `PrincipalFactory`) and `@spinajs/authn-session` (`SessionIssuer`). See [the package set per app type](../02-contracts-and-packages.md#package-set-per-app-type).
- The strategies listed in the app's config. `DefaultAuthnService` fails its boot without an `IdentityStore`, a `PrincipalFactory` or a `SessionIssuer`.

```ts
export default {
  authn: {
    strategies: [{ name: 'local', service: 'LocalPasswordStrategy' }],
  },
};
```

## Steps

1. Build an `AuthnContext` per call: `ip` from the trusted-proxy chain only, a fresh `now` and `purpose: 'login'`.
2. Call `authenticate` with the credentials. It answers `success`, `mfa_required` or `failure`; bad credentials never throw.
3. On `mfa_required`, keep `result.pending` and ask the user for a code of one of `result.steps`. Then call `completeMfa` with the pending session in `ctx.session`.
4. On `success`, call `principalOf(result)` for the `Principal` that authorization uses, and hand `result.session` to the client.
5. Answer every failure the same way. Only a `throttled` failure adds the wait.

```ts sample
import { DI } from '@spinajs/di';
import { AUTHN_FAILURE_BODY, AuthnService } from '@spinajs/authn';
import type { AuthenticationResult, AuthnContext, Principal, SessionHandle } from '@spinajs/authn';

export type LoginAnswer =
  | { readonly status: 'signed-in'; readonly session?: SessionHandle; readonly principal: Principal }
  | { readonly status: 'second-factor'; readonly pending: SessionHandle; readonly steps: readonly string[] }
  | { readonly status: 'refused'; readonly body: typeof AUTHN_FAILURE_BODY; readonly retryAfterSeconds?: number };

async function answer(authn: AuthnService, result: AuthenticationResult): Promise<LoginAnswer> {
  if (result.status === 'success') return { status: 'signed-in', session: result.session, principal: await authn.principalOf(result) };
  if (result.status === 'mfa_required') return { status: 'second-factor', pending: result.pending, steps: result.steps };
  // result.reason goes to the audit event only: one body for every failure.
  return result.reason === 'throttled' ? { status: 'refused', body: AUTHN_FAILURE_BODY, retryAfterSeconds: result.retryAfterSeconds } : { status: 'refused', body: AUTHN_FAILURE_BODY };
}

export async function signIn(login: string, password: string, ip?: string): Promise<LoginAnswer> {
  const authn = await DI.resolve(AuthnService);
  const ctx: AuthnContext = { ip, now: new Date(), purpose: 'login' };
  return answer(authn, await authn.authenticate({ kind: 'password', login, password }, ctx));
}

export async function completeSecondFactor(pending: SessionHandle, step: string, code: string, ip?: string): Promise<LoginAnswer> {
  const authn = await DI.resolve(AuthnService);
  const ctx: AuthnContext = { ip, now: new Date(), purpose: 'login', session: pending };
  return answer(authn, await authn.completeMfa(pending, step, code, ctx));
}
```

## How it works

- `authenticate` runs the `authn.login` action hooks, picks the listed strategies whose `kinds` include `credentials.kind`, counts the attempt in the throttle **before** the password is checked, verifies, checks the identity status, asks the `MfaPolicy`, and only then resets the throttle and issues the session.
- With steps to pass, the session is `pending`: it yields no principal. `completeMfa` asks the policy again, verifies one step, and elevates the session to `aal2` under a new id.
- `principalOf` restores the session and builds the principal through `PrincipalFactory`, with `principal.authn` holding the method, strategy, assurance and login time.

See [Authentication flow](../01-authentication-flow.md) for every step and every audit reason.

## Variations

- **A recovery code.** Pass `RECOVERY_STEP` (`'recovery'`) as the step of `completeMfa`. The first enrolled step that implements `verifyRecovery` checks the code, once.
- **An API token outside HTTP.** `authenticate({ kind: 'bearer', token }, { now: new Date(), purpose: 'request' })` with `@spinajs/authn-token` listed. A per-request success has no session; `principalOf` still works and carries the token's ceiling.
- **Over HTTP.** `@spinajs/authn-http` serves this flow as `POST /auth/login`, `POST /auth/mfa/verify` and `POST /auth/mfa/recovery`, and sets the session cookie. See [Login, logout and MFA routes](../../authn-http/08-login-logout-and-mfa-routes.md).
- **Which methods are on.** `authn.strategies()` returns the listed strategies in list order, for a login page that shows only the configured methods.

## Pitfalls

- **A stale or missing `now`.** The throttle refuses a missing or invalid date. Build the context per call, never once per process.
- **`ip` from a header you do not trust.** Without a real client address the per-IP backoff does nothing; with a forged one, an attacker picks a fresh row per attempt.
- **Telling failures apart.** Sending `result.reason` to the client tells an attacker which accounts exist. Answer `AUTHN_FAILURE_BODY` for all of them.
- **Keeping the old session id.** `completeMfa` and `stepUp` rotate the id; the pending id stops working. Always hand the client the session of the latest result.
- **`principalOf` on a failure.** It takes a `success` result only and throws `InvalidArgument` for anything else.

## See also

- [Authentication flow](../01-authentication-flow.md)
- [Principal and authorization](../07-principal-and-authz.md)
- [Decide who must pass a second factor](03-require-a-second-factor.md)
- [`@spinajs/authn-testing`](../../authn-testing/02-fake-authn-service.md): `FakeAuthnService` for tests of code that calls `AuthnService`
