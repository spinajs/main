# Policies

The package ships `@spinajs/http` policies that guard a controller or a route by the state of authentication: an authenticated caller, a fresh login, a passed or recent second factor, no session, no per-request credential, no impersonation. Attach them with `@Policy`. They read `req.storage.AuthnPrincipal` and `req.storage.AuthnSession`, which [`AuthnMiddleware`](01-request-authentication.md) wrote.

They decide **who** may call, not **what** the caller may do. Permissions belong to [`@spinajs/authz-http`](../authz-http/README.md).

## How it works

1. `@Policy(...)` on a class adds a group to the controller scope, on a method to the route scope. One `@Policy([A, B])` is A AND B; stacked `@Policy` decorators are OR; the controller and route scopes are AND. See [Policies in `@spinajs/http`](../http/13-policies.md).
2. Per request, the policy gate calls `execute(req, route, controller)` on every policy of the route **in parallel**.
3. A policy throws to refuse. The error becomes the answer: 401 with `"error": "unauthenticated"`, or 403 with `"error": "<code>"`, both as the [problem document](07-route-groups.md#shared-answers) every refusal of a route has. With `http.errors.includeStack`, outside production, the body also carries `stack` (see [Error handling](../http/11-error-handling.md)).

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Policy(Authenticated)` | class or method | | 401 `unauthenticated` unless `req.storage.AuthnPrincipal` is set and `authenticated: true`. A pending (pre-MFA) session has no principal and fails. |
| `@Policy(FreshAuth, maxAgeSeconds?)` | class or method | `maxAgeSeconds`: integer `>= 1`; default `authn.freshAuth.maxAgeSeconds`, read when the policy runs | Passes a session principal that logged in within `maxAgeSeconds`, or one that sends its password in the body field `reauthPassword`. See [Fresh authentication](#fresh-authentication). |
| `@Policy(FreshMfa, maxAgeSeconds?)` | class or method | as for `FreshAuth` | Passes a session principal whose second factor was verified within `maxAgeSeconds`; otherwise 403 `fresh_mfa_required`. See [A recent second factor](#a-recent-second-factor). |
| `@Policy(MfaSatisfied)` | class or method | | 401 without a principal. Passes when `principal.authn.assurance` is `aal2`, or the MFA policy (`authn.mfa.policy.service`) requires no step for the principal. Otherwise 403 `mfa_required`. |
| `@Policy(NoSession)` | class or method | | 403 `session_exists` when the request restored any session, active or pending. |
| `@Policy(NotLoggedPolicy)` | class or method | | 403 `already_authenticated` when a principal exists. A pending session passes, so a half-finished login can start over. |
| `@Policy(NoTokenAuthPolicy)` | class or method | | 403 `session_required` when the principal came from a per-request credential (API token, JWT, key, signature): a principal without `authn.sessionHandle`. Anonymous passes. |
| `@Policy(NoImpersonationPolicy)` | class or method | | 403 `impersonating` while `principal.authn.impersonator` is set. Anonymous passes. |

`NoTokenAuthPolicy` and `NoImpersonationPolicy` pass an anonymous caller: combine them with `Authenticated`, as `@Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])`.

### Fresh authentication

The policy `FreshAuth`, the route argument [`@FreshCredentials()`](06-route-arguments.md#a-recent-login-or-the-password) and the service `FreshAuthentication` run the same check:

1. No authenticated principal: 401 `unauthenticated`.
2. A principal that is not a session principal, or no active session: 403 `session_required`.
3. An impersonation: 403 `impersonating`. Impersonation is never fresh.
4. With `authn.freshAuth.requireMfa` on, an identity enrolled in an MFA step whose last [second factor](#a-recent-second-factor) is older than `maxAgeSeconds`: 403 `fresh_mfa_required`. No password is verified.
5. `principal.authn.authenticatedAt` within `maxAgeSeconds`: passes, without credentials.
6. No password (missing or empty): 403 `fresh_auth_required`.
7. The password re-authenticates the session's identity with purpose `'reauth'`, counted in the `reauth` throttle. The login is the email from `IdentityStore.display(identity)`. A password over 1024 characters, an identity without an email, a wrong password or a throttled attempt: 401 with the [login failure body](17-answers-and-response-extensions.md#the-shared-401-body), without `Retry-After`.
8. Success: passes; the argument and the service give the verified credentials.

`FreshAuth` and `@FreshCredentials()` remove the password from a plain-object `req.body` and drop `req.rawBody` before the action runs, and the argument also takes it off the `@Body()` value, so the password reaches no model and no request log. The action sees it only in the verified credentials of the argument.

`maxAgeSeconds` decides for the login and for the second factor. The password is verified through `AuthnService.reauthenticate()` of `@spinajs/authn`.

An inline `reauthPassword` counts for that request only. [`POST /auth/reauth`](08-login-logout-and-mfa-routes.md#post-authreauth) refreshes the session's `authenticatedAt` instead, so the following requests pass step 5.

The error code tells the client which dialog to show:

| 403 | Ask for | Then |
| --- | --- | --- |
| `fresh_auth_required` | the password | retry with `reauthPassword`, or call `POST /auth/reauth` and retry |
| `fresh_mfa_required` | the second factor | send it to [`POST /auth/mfa/step-up`](08-login-logout-and-mfa-routes.md#post-authmfastep-up) and retry |

A session that is stale in both ways hears `fresh_mfa_required` first and `fresh_auth_required` on the retry. Every route of this package and of `@spinajs/users-http` that lists `fresh_auth_required` answers `fresh_mfa_required` too when the key is on, except `POST /user/mfa/disable`, which takes a code itself. `PATCH /user/password` verifies the old password and asks for neither.

Six routes ask an enrolled user for the recent second factor with the key off as well: `POST /user/mfa`, `POST /user/mfa/confirm`, `POST /user/mfa/recovery-codes`, `POST /user/passkeys/options`, `POST /user/passkeys` and `DELETE /user/passkeys/:id` ([Another second factor for an enrolled identity](../authn/09-fresh-authentication.md#another-second-factor-for-an-enrolled-identity)). So does `PATCH /users/:uuid` of `@spinajs/users-http` for the caller's [own new `Email`](../users-http/06-user-administration.md#update-patch-usersuuid).

### A recent second factor

`FreshMfa` refuses the same callers as steps 1 to 3 above, then tests `principal.authn.mfaAt` with [`isMfaFresh`](../authn/09-fresh-authentication.md#a-recent-second-factor). It reads no code from the request. On 403 `fresh_mfa_required` the client asks for the second factor, sends it to [`POST /auth/mfa/step-up`](08-login-logout-and-mfa-routes.md#post-authmfastep-up) and retries.

`MfaSatisfied` asks whether a second factor was ever passed in this session or whether the policy requires none, `FreshMfa` whether one was passed a moment ago. A passkey login that verified the user counts for both. A strategy that reports `aal2` without the time of the second factor passes `MfaSatisfied`, and `FreshMfa` asks for a step.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.freshAuth.maxAgeSeconds` | `integer` | `300` | `>= 1` | Default age of a fresh login for `FreshAuth` and `@FreshCredentials()`, and of the last second factor for `FreshMfa`. |
| `authn.freshAuth.requireMfa` | `boolean` | `false` | | `FreshAuth` and `@FreshCredentials()` also ask an identity enrolled in an MFA step for a recent second factor: 403 `fresh_mfa_required`. Needs an entry in `authn.mfa.steps`. |
| `authn.mfa.policy.service` | `string` | `'DefaultMfaPolicy'` | name of a registered `MfaPolicy` | Policy `MfaSatisfied` asks, injected when the routes are built. An unregistered name, or a service without `required()` and `steps()`, stops the start with `InvalidOption`. So do an entry of `authn.mfa.steps` whose service is not registered and `authn.mfa.policy.forceForRoles` without its services. |

The keys belong to [`@spinajs/authn`](../authn/13-configuration-and-boot-checks.md).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `Authenticated`, `NoSession`, `MfaSatisfied`, `NotLoggedPolicy`, `NoTokenAuthPolicy`, `NoImpersonationPolicy` | resolved by class from `@Policy`, default lifetime | the exported classes | | Subclass and `DI.register(Mine).as(Authenticated)` before `Controllers` resolves. |
| `FreshAuth`, `FreshMfa` | `@NewInstance()`: one instance per route | the exported classes | | As above. |
| `MfaPolicy` | named registration read from `authn.mfa.policy.service` | `DefaultMfaPolicy` from `@spinajs/authn` | your own | See [`@spinajs/authn`: MFA](../authn/04-mfa-policy-and-steps.md). |
| `FreshAuthentication` | `@PerChildInstance()`, injected | the exported class: the check above as `confirm(client, password, ctx, maxAgeSeconds?)` | | For an action that finds out by itself whether it needs the password, see [Route arguments](06-route-arguments.md#a-recent-login-or-the-password). |
| `FreshAuthCheck` | resolved by `FreshAuthentication` on the first check | from `@spinajs/authn`; needs the `IdentityStore` of `@spinajs/users` | | See [`@spinajs/authn`](../authn/README.md). |

## Important behaviour

- **All policies of a route run at once.** A route that combines `FreshAuth` with a policy that answers 404 would verify a password even while that policy refuses. The package's own routes therefore take `@FreshCredentials()`, which runs after the policies and after every other route argument (the role switch through `AuthnRoleSwitchService`, since only the role says whether it needs a password). Do the same on such a route of your own.
- **`FreshAuth` passes only session principals.** A per-request credential always looks fresh, so it is refused.
- **`MfaSatisfied` treats an MFA policy refusal as `mfa_required`.** An enrolment the step list does not cover gives 403; any other policy error fails the request.
- **No policy, no check.** A route without `Authenticated` is open to anonymous callers.
- **`FreshMfa` tests the factor the identity is enrolled in.** A passkey login that verified the user passes too. A first enrolment needs a recent login or the password. [Force the enrolment](../authn/recipes/03-require-a-second-factor.md), so that the owner enrols at the next login.
- `FreshAuth` and `FreshMfa` validate `maxAgeSeconds` in the constructor: a value that is not an integer `>= 1` fails at route registration.

## Best practices

- Put `@Policy(Authenticated)` on the controller and narrow single routes with `FreshAuth` or `MfaSatisfied`.
- Use `FreshAuth`, or `@FreshCredentials()` next to other policies, for routes that hand out lasting credentials or change security settings; clients send `reauthPassword` when the answer is 403 `fresh_auth_required`.
- Use `[Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` for routes that manage credentials: an API token must not mint tokens, and an impersonator must not leave credentials behind.

## Patterns and antipatterns

```ts
// Don't: NoTokenAuthPolicy alone lets anonymous callers through
@Policy(NoTokenAuthPolicy)
@Post('export')
public async export() { /* ... */ }

// Do: require a session principal
@Policy([Authenticated, NoTokenAuthPolicy])
@Post('export')
public async export() { /* ... */ }
```

## Examples

### Require a recent login to delete a project

```ts sample
import '@spinajs/authn-http';
import { Authenticated, FreshAuth, Identity, MfaSatisfied } from '@spinajs/authn-http';
import type { AuthnIdentity } from '@spinajs/authn-http';
import { BaseController, BasePath, Del, Get, Ok, Param, Policy } from '@spinajs/http';

@BasePath('projects')
@Policy(Authenticated)
export class ProjectsController extends BaseController {
  @Get(':id')
  public async show(@Param() id: string) {
    return new Ok({ id });
  }

  /** A login within 10 minutes, or `reauthPassword` in the body, and a passed second factor. */
  @Del(':id')
  @Policy([FreshAuth, MfaSatisfied], 600)
  public async remove(@Param() id: string, @Identity() who: AuthnIdentity) {
    return new Ok({ id, removedBy: who.identity.id });
  }
}
```

`@Policy([FreshAuth, MfaSatisfied], 600)` passes `600` to the constructor of every policy in the group; `MfaSatisfied` ignores it.

## Related

- [Policies in `@spinajs/http`](../http/13-policies.md): groups, scopes and the policy gate.
- [Route arguments](06-route-arguments.md): read the caller inside the route.
- [Socket sessions](18-socket-sessions.md): the policies exported for socket controllers.
- [`@spinajs/authz-http`: protecting routes](../authz-http/01-protecting-routes.md): permission checks after authentication.
