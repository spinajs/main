# Route groups

The package mounts its routes from seventeen controllers in `lib/v3/controllers`, which the shipped config adds to the controller scan. Most groups switch on by themselves when the service behind them is registered: install the strategy package (or `@spinajs/users`) and the routes appear; leave it out and they answer 404 as if they did not exist.

## How it works

1. The shipped config adds the controllers directory to `system.dirs.controllers`; the [controller discovery](../http/03-controller-discovery.md) of `@spinajs/http` mounts every controller in it.
2. A controller of an optional group carries a **gate policy** as its first controller-scope `@Policy`. Per request the gate checks that the group's service is registered in the container the gate resolves from. Most gates are built with `serviceRegistered(service, message)`, which returns a `ServiceGate` subclass for one service.
3. Before routing, the server middleware `SwitchedOffGroups` (registered with `AuthnMiddleware`, run after every other server middleware) asks the gates of the route the request's method reaches. When the route's group is off it answers with the app's answer for a path no route serves (`NotFoundMiddleware`). On the route's own methods (and `HEAD` of a `GET` route) that is the same status, headers and body as an unknown path, except the problem body's `instance` (and the `Content-Length` and `ETag` that follow from it), which names the route pattern, as on every 404 of a mounted route. A method the route does not take is not looked at: it answers http's 405 with the route's `Allow` list, and `OPTIONS` Express's 200 with the `Allow` list, the same answers as while the group is on. Nothing in the answer or the log names the group or its service, and an anonymous caller hears 404, not 401. A server middleware ordered after `Number.MAX_SAFE_INTEGER` (an `Order` of `Infinity`) does not run for a switched-off path; one that changes the answer makes the two answers differ.
4. The gate itself still runs per request as the first policy. It refuses with 404 `{ "error": "not_found", ... }` only where `SwitchedOffGroups` is not mounted: when the package was imported after the `HttpServer` was built.
5. An open group answers with its routes' own policies and field checks.

| Group | Gate | Switched on by | Page |
| --- | --- | --- | --- |
| Login, logout, whoami, MFA completion | none | always on | [Login, logout and MFA routes](08-login-logout-and-mfa-routes.md) |
| Own sessions | none | always on | [Session management routes](09-session-management-routes.md) |
| Active role | `RoleSourceRegistered` | a registered `RoleSource` (`RbacRoleSource` of `@spinajs/users`) and a registered `PrincipalFactory` | [Active role routes](10-active-role-routes.md) |
| Impersonation | `ImpersonationGuardRegistered` | a registered `ImpersonationGuard` (`AuthzImpersonationGuard` of `@spinajs/users`) | [Impersonation routes](11-impersonation-routes.md) |
| Password | `PasswordServiceRegistered` | a registered `PasswordService` ([`@spinajs/authn-local`](../authn-local/README.md)) | [Password routes](12-password-routes.md) |
| Registration | `IdentityRegistrarRegistered` | a registered `IdentityRegistrar` that is switched on (`UserIdentityRegistrar` of `@spinajs/users`, `users.registration.enabled`) | [Registration route](22-registration-route.md) |
| Address verification | `AddressVerificationRegistered` | a registered `PasswordService` that offers `requestVerification` and `redeemVerification` (`LocalPasswordService`) | [Verification routes](21-verification-routes.md) |
| Passkeys | `PasskeyRoutesOn` | a registered `PasskeyService` ([`@spinajs/authn-webauthn`](../authn-webauthn/README.md)) and a strategy in `authn.strategies` that takes `webauthn` credentials | [Input validation](24-input-validation.md) |
| Code login | `CodeLoginRegistered` | a registered `PasswordService` that offers `requestCode` (`LocalPasswordService`); the login also needs the `email-code` strategy | [Code routes](22-code-routes.md) |
| MFA enrolment | `TotpEnrolmentOn` | a registered `MfaEnrolmentService` whose `enabled(steps)` is true for the steps of the configured MFA policy. For `TotpService` of [`@spinajs/authn-totp`](../authn-totp/README.md): `authn.mfa.steps` lists `TotpMfaStep` itself, not a subclass, and `authn.mfa.encryptionKey.secret` is set | [MFA enrolment routes](13-mfa-enrolment-routes.md) |
| API tokens | `TokenServiceRegistered` | a registered `TokenService` ([`@spinajs/authn-token`](../authn-token/README.md)) | [API token routes](14-api-token-routes.md) |
| Keys | `KeyRoutesOn` | a registered `KeyRegistry` ([`@spinajs/authn-keys`](../authn-keys/README.md)) and `authn.keys.challenge.audience` or `authn.keys.assertion.audience` set | [Key routes](15-key-routes.md) |
| JWKS | `JwsSignerRegistered` | a registered `JwsSigner` (`authn.keys.signer` of [`@spinajs/authn-keys`](../authn-keys/10-signing-keys.md)) | [JWKS route](20-jwks-route.md) |
| Credential admin | `CredentialAdminRuleRegistered`, plus a gate per route | a `CredentialAdminRule` class registered as an `ActionHook` (`AuthzCredentialAdminRule` of `@spinajs/users`); each route also needs its own service | [Credential admin routes](16-credential-admin-routes.md) |

## Every route

| Method | Path | Controller | Route policies | Auth needed |
| --- | --- | --- | --- | --- |
| `POST` | `/auth/login` | `AuthnLoginController` | | none |
| `POST` | `/auth/logout` | `AuthnLoginController` | | any session, pending included |
| `GET` | `/auth` | `AuthnLoginController` | | principal or pending session |
| `POST` | `/auth/mfa/verify` | `AuthnMfaController` | `PendingSessionOnly` | pending session |
| `POST` | `/auth/mfa/recovery` | `AuthnMfaController` | `PendingSessionOnly` | pending session |
| `POST` | `/auth/mfa/step-up` | `AuthnMfaController` | `ActiveSessionOnly` | active session |
| `POST` | `/auth/mfa/challenge` | `AuthnMfaController` | `OwnSessionOnly` | any session, pending included; no impersonation |
| `POST` | `/auth/reauth` | `AuthnReauthController` | `ActiveSessionOnly` | active session |
| `POST` | `/auth/code/request` | `AuthnCodeLoginController` | | none |
| `POST` | `/auth/code/login` | `AuthnCodeLoginController` | | none |
| `POST` | `/auth/passkeys/challenge` | `AuthnPasskeyController` | | none; a session of the caller's own for the WebAuthn MFA step |
| `POST` | `/auth/passkeys/login` | `AuthnPasskeyController` | | none |
| `POST` | `/user/passkeys/options` | `AuthnPasskeyController` | `[Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` | session principal, fresh, second factor |
| `POST` | `/user/passkeys` | `AuthnPasskeyController` | same | session principal, fresh, second factor |
| `GET` | `/user/passkeys` | `AuthnPasskeyController` | same | session principal |
| `DELETE` | `/user/passkeys/:id` | `AuthnPasskeyController` | same | session principal, second factor |
| `GET` | `/user/sessions` | `AuthnSessionsController` | `[Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` (controller) | session principal |
| `DELETE` | `/user/sessions/:handle` | `AuthnSessionsController` | same | session principal |
| `DELETE` | `/user/sessions` | `AuthnSessionsController` | same | session principal |
| `GET` | `/auth/active-role` | `AuthnActiveRoleController` | `[Authenticated, NoTokenAuthPolicy]` | session principal |
| `POST` | `/auth/active-role` | `AuthnActiveRoleController` | `[Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` | session principal |
| `GET` | `/auth/impersonate` | `AuthnImpersonationController` | `Authenticated` | principal |
| `POST` | `/auth/impersonate` | `AuthnImpersonationController` | `[Authenticated, MfaSatisfied]` | session principal, fresh |
| `DELETE` | `/auth/impersonate` | `AuthnImpersonationController` | `Authenticated` | impersonation session |
| `GET` | `/auth/password/policy` | `AuthnPasswordController` | | none |
| `POST` | `/auth/password/reset-request` | `AuthnPasswordController` | | none |
| `POST` | `/auth/password/reset` | `AuthnPasswordController` | | none |
| `PATCH` | `/user/password` | `AuthnPasswordController` | `[Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` | session principal |
| `POST` | `/auth/register` | `AuthnRegistrationController` | | none |
| `POST` | `/auth/verify/request` | `AuthnVerificationController` | `[Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` | session principal |
| `POST` | `/auth/verify` | `AuthnVerificationController` | | none |
| `GET` | `/user/mfa` | `AuthnMfaEnrolmentController` | `[Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` | session principal |
| `POST` | `/user/mfa` | `AuthnMfaEnrolmentController` | the group above, or `PendingMfaEnrolment` | session principal or forced-enrolment pending session, fresh, second factor |
| `POST` | `/user/mfa/confirm` | `AuthnMfaEnrolmentController` | the group above, or `PendingMfaEnrolment` | session principal or forced-enrolment pending session, second factor |
| `POST` | `/user/mfa/disable` | `AuthnMfaEnrolmentController` | `[Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` | session principal, fresh |
| `POST` | `/user/mfa/recovery-codes` | `AuthnMfaEnrolmentController` | same | session principal, fresh, second factor |
| `GET` | `/user/tokens` | `AuthnTokensController` | `[Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` | session principal |
| `POST` | `/user/tokens` | `AuthnTokensController` | same | session principal, fresh |
| `DELETE` | `/user/tokens/:uuid` | `AuthnTokensController` | same | session principal |
| `POST` | `/user/tokens/:uuid/rotate` | `AuthnTokensController` | same | session principal, fresh |
| `PATCH` | `/user/tokens/:uuid` | `AuthnTokensController` | same | session principal |
| `POST` | `/auth/tokens/revoke` | `AuthnTokenRevocationController` | none | none (the secret in the body) |
| `GET` | `/user/keys` | `AuthnKeysController` | `[Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` | user session principal |
| `POST` | `/user/keys` | `AuthnKeysController` | same | user session principal, fresh |
| `DELETE` | `/user/keys/:kid` | `AuthnKeysController` | same | user session principal |
| `POST` | `/auth/keys/challenge` | `AuthnKeysController` | | none for `login`; user session for `register` |
| `POST` | `/auth/keys/login` | `AuthnKeysController` | | none |
| `GET` | `/.well-known/jwks.json` | `AuthnJwksController` | | none |
| `POST` | `/authn/admin/users/:uuid/password-reset` | `AuthnCredentialAdminController` | `[PasswordServiceRegistered, Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` | admin session principal, fresh |
| `POST` | `/authn/admin/users/:uuid/mfa-reset` | `AuthnCredentialAdminController` | `[AdminMfaResetOn, Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` | same |
| `DELETE` | `/authn/admin/users/:uuid/sessions` | `AuthnCredentialAdminController` | `[SessionIssuerRegistered, Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` | same |
| `DELETE` | `/authn/admin/users/:uuid/tokens` | `AuthnCredentialAdminController` | `[TokenServiceRegistered, Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` | same |

"Session principal" means a principal from a session cookie: an API token, JWT, key or signature caller gets 403 `session_required`. "Fresh" means a login within `authn.freshAuth.maxAgeSeconds` or the account password in the body, and under `authn.freshAuth.requireMfa` a recent second factor as well; see [Fresh authentication](05-policies.md#fresh-authentication). "Second factor" means a second factor verified within the same age, from a caller who is enrolled in one; a caller who is not passes.

The credential admin paths above mount under `authn.http.admin.basePath` (default `authn/admin/users`), and every route of the group moves with it; see [Credential admin routes](16-credential-admin-routes.md#configuration).

## Shared answers

| Status | Body | When |
| --- | --- | --- |
| 401 | `{ "error": { "code": "E_AUTH_FAILED", "message": "login or password incorrect" }, "message": "login or password incorrect" }` | Every failed authentication: login, MFA code, re-authentication password, reset secret, old password. `Retry-After` only for a throttled or [rate-limited](25-rate-limits.md) login (password, code, key or passkey), MFA code or reset redemption, never for a re-authentication. See [the shared 401 body](17-answers-and-response-extensions.md#the-shared-401-body). |
| 401 | `{ "error": "unauthenticated", "message": "..." }` | No authenticated principal, or the session ended during the request. |
| 403 | `{ "error": "<code>", "message": "..." }` | A policy or route refused an authenticated caller. Codes: `session_required`, `impersonating`, `fresh_auth_required`, `fresh_mfa_required`, `mfa_required`, `already_authenticated`, `session_exists`, `role_not_held`, `impersonation_refused`, `mfa_not_pending`, `forbidden`, `protected_role`, `escalation`. |
| 403 | `{ "error": { "code": "E_CSRF_ORIGIN", ... } }` | [CSRF origin guard](04-csrf-origin-guard.md). |
| 404 | the answer of a path no route serves, with `instance` naming the route pattern; 405 with `Allow` on a method the route does not take | A switched-off group or route. |
| 429 | `{ "error": "throttled", "message": "..." }` | A throttled or [rate-limited](25-rate-limits.md) password reset request, code request, verification, registration, key challenge or passkey challenge, or a throttled token revocation (no rate limit ships there); with `Retry-After`. |

Bodies of thrown errors (`unauthenticated`, policy 403s) also carry `stack` outside production; see [Error handling](../http/11-error-handling.md). The login failure body is built as a response and never carries `stack`.

Answers about an account, its session or its credentials carry `Cache-Control: no-store`.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Route controllers | mounted by the controller scan from the shipped `system.dirs.controllers` entry | the seventeen `Authn*Controller` classes | | Not exported. Switch a group through its service and add fields to the answers with `AuthnResponseExtension`. <!-- TODO(docs-hook): verify whether an app can replace or drop a single shipped controller (config arrays concatenate across files) --> |
| Group gates | resolved by class from `@Policy` | `RoleSourceRegistered`, `ImpersonationGuardRegistered`, `PasswordServiceRegistered`, `AddressVerificationRegistered`, `IdentityRegistrarRegistered`, `CodeLoginRegistered`, `PasskeyRoutesOn`, `TotpEnrolmentOn`, `TokenServiceRegistered`, `KeyRoutesOn`, `CredentialAdminRuleRegistered`, `SessionIssuerRegistered`, `AdminMfaResetOn` | | Not exported; switch a group by registering or not registering its service. |
| `AuthnResponseExtension` | `Array.ofType` | none in this package | `AccessResponseExtension` of `@spinajs/users` | See [Answers and response extensions](17-answers-and-response-extensions.md). |

## Important behaviour

- Switching a group off is a registration decision, not a config flag. A group whose service is not registered answers 404 on every route.
- Gates check the registration per request, so a service registered after boot switches its group on (a controller that takes the service when it is built, such as the active role and password controllers, still needs a server restart).
- A switched-off group names neither itself nor its service. It can be told from a path no route serves by the `instance` route pattern and by the 405 on other methods, and from a group that is on only by the status of the route's own methods (404 against the route's own answer). An app that replaces `NotFoundMiddleware` gets its own answer on a switched-off path and an unknown one.
- A route's own policies run in parallel with the gate. Routes that verify a password (`POST /user/tokens`, `POST /user/tokens/:uuid/rotate`, `POST /user/keys`, the admin routes) therefore do it in the handler, after the gate, never as a `FreshAuth` policy.
- Request bodies are read by their camelCase field names only (`login`, `password`, `role`, `target`, `expiresAt`, ...); each route page lists them. Every body DTO is closed: any other key is refused, with 400 `invalid_field` or the route's own answer for bad input (the login failure body on the login, MFA completion and `POST /auth/password/reset` routes). A body with `Email` instead of `login` is refused. See [Input validation](24-input-validation.md).
- The JSDoc of each route carries `@tags`, `@security`, `@returns` and `@response` for [`@spinajs/http-swagger`](../http-swagger/README.md). The request bodies are the routes' DTOs: http-swagger documents a `@Body()` argument from its `@Schema` (see [Input validation](24-input-validation.md)). `AuthnHttpSchemaProvider` (registered when the package loads) serves the named answer and error schemas of `AUTHN_HTTP_SCHEMAS`: the answers (`AuthnLoginAnswer` is the principal summary or the pending `{ MfaRequired, MfaEnrol }`; `AuthnPasskeyCeremony`, `AuthnPasskeyEntry`, `AuthnRegistrationAnswer`, `AuthnTokenUpdated`, `AuthnEmpty` and the rest) and the error bodies `AuthnFailure`, `AuthnError` and `AuthnUnauthorized` (either of the two). The operationIds stay `<Controller>_<method>`.

## Related

- [Controller discovery](../http/03-controller-discovery.md): how the shipped controllers directory is scanned.
- [Policies](05-policies.md): the authentication policies the routes use.
- [`@spinajs/users-http`](../users-http/README.md): the user and account routes that sit next to these.
