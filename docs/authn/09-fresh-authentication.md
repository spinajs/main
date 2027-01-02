# Fresh authentication

Sensitive actions (change a password, enrol MFA, create a token, start an impersonation, link an account) need proof that the user is at the keyboard now, not only that a session exists. `FreshAuthCheck` answers that for code that holds a session handle. `@spinajs/authn-http` wraps it in the `FreshAuth` route policy.

## Which one to take

| You have | Take |
| --- | --- |
| A route of `@spinajs/http` | The [`FreshAuth` policy](../authn-http/05-policies.md) |
| A service with the restored `Session` and the password the user sent | `FreshAuthCheck.confirm` |
| A service with a session handle and credentials of any kind, that needs only yes or no | `FreshAuthCheck.check` |

## How it works

`FreshAuthCheck.check(session, ctx, reauth?)`:

1. Restores the session by its raw id. A handle without an id, a session that is gone, one that is not `active` (a pending session is not) and an impersonation all answer `false`. `reauth` is not tried.
2. With `authn.freshAuth.requireMfa` on, an identity enrolled in a step of `authn.mfa.steps` whose session has no [recent second factor](#a-recent-second-factor) answers `false`. `reauth` is not tried: a password does not replace the step.
3. A session whose `facts.authenticatedAt` lies within `authn.freshAuth.maxAgeSeconds` before `ctx.now` answers `true`. `reauth` is not looked at.
4. Otherwise, with `reauth` given, `AuthnService.reauthenticate(session, reauth, ctx)` decides: an interactive strategy verifies, the `reauth` throttle counts, and the identity must be the session's own. Without `reauth` the answer is `false`.

`check` never throws for a bad session or bad credentials. A successful re-authentication counts for the current request only: it changes no fact and does not rotate the session id.

### The password the user sent: `confirm(session, password, ctx, maxAgeSeconds?)`

Code that holds the restored `Session` and the password from a request body calls `confirm` instead. It applies the rules of `check` and says what is missing:

| Answer | Meaning |
| --- | --- |
| `{ ok: true, credentials? }` | The login is recent, or the password was right. `credentials` are the verified ones |
| `{ ok: false, code: 'session_required' }` | The session is pending or an impersonation |
| `{ ok: false, code: 'fresh_mfa_required' }` | `requireMfa` asks for the second factor |
| `{ ok: false, code: 'fresh_auth_required' }` | The login is not recent and there is no password |
| `{ ok: false, code: 'reauth_failed' }` | The password is wrong, throttled, or longer than 1024 characters (audited as `password_too_long`) |

`passwordCredentials(session, password, ctx)` only builds the credentials of the session's identity, for code that calls `reauthenticate` or `reauthenticateSession` itself.

### Refreshing the session

A route can make a re-authentication last: `AuthnService.reauthenticateSession(session, credentials, ctx)` re-authenticates as above and moves the session to a new id with a fresh `authenticatedAt`, keeping its identity, assurance, MFA steps and data. Every fresh-auth check then passes for `maxAgeSeconds`. Two routes do this:

- `POST /auth/reauth` in `@spinajs/authn-http`, with the password.
- `GET /auth/oidc/:provider/reauth` in `@spinajs/authn-oidc`, for users who log in through an OIDC provider. The provider must log the user in again (`prompt=login`, `max_age=0`), and the callback checks the ID token's `auth_time`.

`isFresh(facts, now, maxAgeSeconds)` is the pure age test, also usable on `principal.authn`. It is `true` when `authenticatedAt` lies within `maxAgeSeconds` before `now`, the boundary included. A time after `now`, an invalid time and any impersonation are not fresh. A `maxAgeSeconds` that is not a positive finite number throws `InvalidArgument`.

### A recent second factor

`isMfaFresh(facts, now, maxAgeSeconds)` is the same test on `facts.mfaAt`, the time a second factor was last verified. `AuthnService.completeMfa` and `AuthnService.stepUp` set it, with a recovery code too, and so does a passkey login whose authenticator verified the user (`mfaAt` of the [strategy outcome](03-strategies.md#the-authenticationstrategy-contract)); a password re-authentication leaves it as it is. Without `mfaAt` the answer is `false`, however recent the login is:

- a login through an external provider, also one that asked for a second factor: that may have been hours ago;
- a passkey login without user verification;
- a session stored by a release without `mfaAt`;
- a per-request credential, such as a token or a key.

To pass, the user answers a step again through `AuthnService.stepUp` (`POST /auth/mfa/step-up`). The step must be another factor than [the one of the login](04-mfa-policy-and-steps.md#the-factor-of-the-login): a user who signed in with a passkey uses another factor, or signs in again with a passkey that verifies the user (PIN or biometrics). An identity enrolled in no step enrols one first, or signs in with such a passkey. The test covers the factor the identity is enrolled in. A first enrolment needs a recent login or the password. [Force the enrolment](recipes/03-require-a-second-factor.md), so that the owner enrols at the next login. `@spinajs/authn-http` wraps the test in the [`FreshMfa` route policy](../authn-http/05-policies.md#a-recent-second-factor).

### Fresh authentication that also asks for the second factor

`FreshAuthCheck` guards the framework's own sensitive routes: the active role switch, an impersonation, account linking, API tokens, keys, passkeys, credential and user administration. `FreshMfa` cannot be put on them. Set `authn.freshAuth.requireMfa` to `true` and they need both: a recent login or the password, and a second factor verified within the same age.

- An identity enrolled in no step keeps the login-age rule: it has nothing to answer with. [Force the enrolment](recipes/03-require-a-second-factor.md) and the owner of the account enrols at the next login.
- List at least one step in `authn.mfa.steps`: with the key on and no step the configuration is refused at boot, also when an `MfaPolicy` of your own brings the steps. List `WebAuthnMfaStep` whenever you list `PasskeyStrategy`: a user with passkeys counts as enrolled only when the step is listed.
- `FreshAuthCheck.needsMfa(identity, facts, now, maxAgeSeconds?)` says whether the second factor is what is missing. Code that shows a dialog calls `confirm`, or `needsMfa` before `check`, because `check` answers only `true` or `false`. The routes of `@spinajs/authn-http` answer 403 `fresh_mfa_required` for it and 403 `fresh_auth_required` for the password.
- An enrolment confirmed in the session is not a recent second factor: right after confirming TOTP the user is asked for the next code.
- `PATCH /user/password` verifies the old password itself; `requireMfa` does not apply to it.

### Another second factor for an enrolled identity

An identity enrolled in a step of `authn.mfa.steps` shows a recent second factor before it gets another one, new recovery codes, or removes a passkey, whatever `authn.freshAuth.requireMfa` says. The password does not replace it. The first factor of an identity needs the login age alone.

- The routes of `@spinajs/authn-http` check it: `POST /user/mfa`, `POST /user/mfa/confirm`, `POST /user/mfa/recovery-codes`, `POST /user/passkeys/options`, `POST /user/passkeys` and `DELETE /user/passkeys/:id` answer 403 `fresh_mfa_required`.
- `PATCH /users/:uuid` of `@spinajs/users-http` checks it when the caller changes their own `Email`: a step may mail its codes there.
- `FreshAuthCheck.lacksRecentMfa(identity, facts, now, maxAgeSeconds?)` is the same test for your own enrolment routes. `TotpService`, `PasskeyService` and the `MfaStep` classes do not ask it: code that calls them asks first.
- A recovery code is a second factor too. A user who lost the authenticator app and has no recovery code left needs an [administrator's reset](../authn-http/16-credential-admin-routes.md), which removes TOTP and its recovery codes only. A lost security key or passkey is removed by [support code of your own](../authn-webauthn/03-passkey-management.md) with `PasskeyService.remove`.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.freshAuth.maxAgeSeconds` | `integer` | `300` | ≥ 1 | A session authenticated this many seconds ago or less counts as fresh |
| `authn.freshAuth.requireMfa` | `boolean` | `false` | | `FreshAuthCheck` also needs a second factor verified within `maxAgeSeconds`, for an identity enrolled in an MFA step. Needs an entry in `authn.mfa.steps` |

```ts
authn: { mfa: { steps: [{ name: 'webauthn', service: 'WebAuthnMfaStep' }] }, freshAuth: { maxAgeSeconds: 300, requireMfa: true } }
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `FreshAuthCheck` | Class token, per child container | `FreshAuthCheck` | None | Not meant to be replaced; it needs a registered `SessionIssuer` and `IdentityStore` |

It is not named `FreshAuth`: DI keys classes by name, and the route policy in `@spinajs/authn-http` has that name.

## Important behaviour

- An impersonation is never fresh. The impersonator must not act on the target's credentials.
- `reauth` takes only interactive credentials, such as a password. A token or key the client holds does not prove presence.
- Re-authentication attempts count into the `reauth` throttle flow, keyed by the identity.

## Best practices

- Pass the password inline as `reauth` instead of sending the user to log in again: the session id stays the same.
- When the user is about to do several sensitive actions, re-authenticate once through `POST /auth/reauth` or the OIDC reauth route instead of asking for the password on each request.
- Set `ctx.purpose` to `reauth` when you call `check` from your own code.

## Examples

### Guard an action with fresh authentication

```ts sample
import { FreshAuthCheck } from '@spinajs/authn';
import type { AuthnContext, FreshAuthCode, Session } from '@spinajs/authn';

export async function guarded(check: FreshAuthCheck, session: Session, ctx: AuthnContext, password?: string): Promise<'done' | FreshAuthCode> {
  const fresh = await check.confirm(session, password, ctx);
  return fresh.ok ? 'done' : fresh.code;
}
```

## Related

- [Authentication flow](01-authentication-flow.md#re-authentication-reauthenticate): what `reauthenticate` checks.
- [`@spinajs/authn-http`](../authn-http/README.md): the `FreshAuth` and `FreshMfa` policies, the `reauthPassword` body field and [`POST /auth/reauth`](../authn-http/08-login-logout-and-mfa-routes.md#post-authreauth).
- [OIDC login flow](../authn-oidc/01-login-flow.md#re-authentication-get-authoidcproviderreauth): re-authentication through the provider.
- [Account linking](10-account-linking.md) and [Impersonation](11-impersonation-and-active-role.md): both call `FreshAuthCheck`.
