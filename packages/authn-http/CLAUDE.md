# @spinajs/authn-http

For editing this package. Behaviour and API: [docs/authn-http/README.md](../../docs/authn-http/README.md), one page per
route group or middleware; read the page you change. A mistake opens an account or tells a stranger that one exists.

## Test

From `packages/authn-http`, one file: `npx ts-mocha -p tsconfig.json --no-config --extension ts -n loader=ts-node/esm`
`--file test/lost-rejections.ts test/v3/<file>.test.ts --grep "<name>" --bail`. Same for `v3-app`, `v3-socket`.

- The suite is three processes with their own container. `v3-app` must not load the barrel or `@spinajs/users`, or its
  session store is no longer the only one.
- `test/v3-app`: each test file starts its own app (`startApp` in `app.ts`), each case of `behaviour/` too. Only what a
  package registers on import stays, and it counts only when imported before the app starts. So `behaviour/`,
  which imports the strategy packages, runs last (`.mocharc.v3-app.json`).
- `suites/*.ts` without `.test` run from `behaviour/n8b.test.ts`: pick one with `--grep` on that file.
- `lost-rejections.ts` turns a compile error inside a hook into a failure; without it the run ends green.
- `switched-on`, `route-groups-boot`, `check-config-cli`, `di-name-clash`, `authn-api-contract` and `openapi` read the
  built `lib/`: build first.

## Invariants

- **Every failed login, code and re-authentication returns `authnFailureResponse()`**, on a login route also for a body
  the DTO refuses. A thrown error has another body. No `Retry-After` on a re-authentication or a password change.
- **Anonymous route with a body: `@AuthnRateLimit`, `@BotCheck`, `@IpThrottle`, `@OnInvalidInput`, in this order.** The
  IP gate then runs before the paid check and counts refused bodies. Tests: `rate-limit-routes`, `ip-throttle-gate`.
  The passkey challenge counts in its handler instead, because only a login challenge counts there.
- **Check a password with the argument `@FreshCredentials()`, not with a `FreshAuth` policy next to another one.** http
  runs all policies at once: a caller that `RouteOn` or `NoTokenAuthPolicy` refuses would still cost an attempt. A service
  that checks the password itself gets it from `@ReauthCredentials()`. The role switch knows only in its action whether the
  role asks for a password, so it calls `freshAuthOrAnswer`.
- **A route that gives out or removes a second factor has `FreshMfaIfEnrolled` last in its policy group**, whatever
  `requireMfa` says. 403 `fresh_mfa_required` means step up and retry. `/user/mfa/disable` takes a code instead.
- **`AuthnSession` and `client.session` may be pending (before MFA).** Only `principal.authenticated` means signed in.
- **The client address is `clientOf(req).ip`, never `req.ip`.** Express does not know authn's proxy setting.
- **A principal resolver answers `undefined` for "not mine" and `null` for "mine, but refused".** `null` stops the
  search, so a bad credential never falls through to the next one. A store error is thrown (500), never anonymous.
- **A body without raw bytes gives the signature check random bytes** (`signedBytesOf` in `middleware/authn.ts`): it never
  verifies as "no body".
- **Session ids and cookie values reach a log only through `logHash`**: the plain sha256 of an id is its storage key.
- **A controller that needs a service says so with `@MountWhen`** and a condition of `src/route-groups.ts`. A condition
  asks `hasRegistered` before it resolves, or a missing service stops the start. Only what can change while the app runs,
  or differs per route, uses the policy `RouteOn`, first in the only group of its scope. A route left without a policy
  carries `@Public(reason)`. `route-groups.test.ts` and `route-groups-boot.test.ts` pin this.
- **A controller takes the services of other authn packages with `@LazyInject`, not `@Autoinject`**, which stops the boot
  of an app that does not have them. Two stay `@Autoinject`, so that a wrong setting stops the start: `PasswordService`
  in the password and `MfaEnrolmentService` in the MFA enrolment controller. http never builds an unmounted controller.
- **What loads by itself registers nothing extra.** The barrel reaches no controller, `@spinajs/users` or authn-totp
  root; the shipped config imports `csrf-log.ts`, not `csrf.ts`; the CLI command loads packages in `execute()`.
- **Side-effect imports in controllers stay** (webhook sink, `registration-mail-hook`, `hooks.ts`): an app without the
  barrel gets them only through the controller scan. `controller-scan-hooks.test.ts` pins the sink.
- **An inline password field has no `maxLength` in its DTO and is named in `@Body({ sensitive })`.** `reauthCredentials`
  refuses a long one and audits it. **`USER_ID_PARAM` is lower case only**, or a store revokes nothing for the upper-case form.
- **A body DTO checks its values in the schema and gives a built value with a method** (`AuthnTokenCreateBody.options()`). Not
  with a getter: the constructor assigns the fields of the body, so a field of that name would throw, a 500.
- **An action takes a checked session or principal as an argument** (`@ActiveSession()`, `@PendingSession()`,
  `@CurrentSession()`, `@AuthnPrincipal()`), not with a call. The checks are in `policies/v3/session-state.ts`
  and `principal.ts`, next to the policies, which answer before the rate limit and the body. `ActiveSessionOnly` answers
  `mfa_pending` where `@ActiveSession()` answers `session_required`. `@PendingSession()` and `@CurrentSession()` are not
  exported. The `AuthnContext` comes from `@RequestContext(purpose)`, with `session: false` on a public route, not from
  `contextOf(client, ...)`. A password check in an action gets that context: one request has one time in the audit and
  the throttle.
- **The order of arguments is behaviour:** http reads those of equal `Priority` from the last to the first, so `:uuid` is
  last where 404 wins. Session and principal come after them (-10), so a refused body answers first, and the password
  check last of all (-20), so none of them costs an attempt. It reads the password from the body DTO and the context from
  `@RequestContext()`: a route needs both.

## Where a change reaches further

- **A route**: the snapshot of `openapi.test.ts` (rewrite it with `UPDATE_SNAPSHOTS=1`, read the diff), `src/v3/schemas.ts`,
  docs `07-route-groups`; its limit in `rate-limit-config.ts`, the table of `rate-limit-routes.test.ts` and docs
  `25-rate-limits` or `26-session-route-rate-limits`. **A hook action**: docs `23-action-hooks`.
- **Session cookie rules** live in `SessionCookies` only; http and sockets read through it. `session-cookies.test.ts` runs
  each cookie form through a request and a handshake.
- **Policies exported by `./socket`** must not read `AuthnSession`: a socket call has none.
- **`AuthnSession`, `publicOriginOf`, `stampClient`, `AuthnLogoutExtension`**: authn-oidc.
  **`FreshAuth`, `responses.ts`**: users-http.

## Old patterns

They break the rules of `using-di`, `using-http` or `shared-helpers`. Do not copy or extend them: functions that take
the container and get `this._container` (`policies/v3/fresh-auth.ts`, `reauthOf`, `mfaPolicyOf`,
`v3/logout-extension.ts`), `pendingSessionKey`, a `catch` with `refusedByHook`, the own 429 response class.
