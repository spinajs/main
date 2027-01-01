# @spinajs/authn-oidc

For editing this package. Behaviour and API: [docs/authn-oidc/README.md](../../docs/authn-oidc/README.md); every check
of the flow: [09-security.md](../../docs/authn-oidc/09-security.md). A check moved or dropped here leaves the happy
path green and lets somebody sign in as another user.

## Test

From `packages/authn-oidc`, one file or one test:
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/flow.test.ts --grep "<name>" --bail`.

- No test calls a real provider. `world()` (`test/support/world.ts`) gives the flow over `FakeIdp` and in-memory
  stores; `FakeIdp` can tamper with a token, fail a URL or hold it. `test/core.test.ts` runs the real `AuthnService`.
- `test/acceptance.test.ts` runs on SQLite, then on Postgres at `127.0.0.1:15432` in a database it creates. Without
  that server the Postgres half is skipped; `N10_REQUIRE_PG=1` makes it a failure.
- `test/contracts.test.ts` asserts phrases of the doc comments in `src/contracts.ts` and the list of runtime exports.

## Invariants

- **The callback claims the state before any call to the provider**, so a replay never reaches the token endpoint.
  Test: "claims the state before any network call".
- **A new flow cookie member goes into `OidcFlow`, `canonical()`, `KEYS` and `decodeFlow()` together.** The cookie is
  not signed: a member missing from `canonical()` can be changed without changing `state`. Test: "binds the state to
  every member".
- **The labels and member order in `flow/cookie.ts` are a format**: a change fails sign-ins under way during a deploy.
- **Each flow mode is refused by the branches of the others.** `verify()` takes `login`, or `reauth` with that purpose;
  only `verifyLink()` takes `link`. Tests: "never runs a link flow as a login", "never logs in with a reauth flow".
- **`sessionHop()` runs before anything is verified or claimed**: the same callback URL comes back with the cookie.
- **A browser success is a 200 page that moves on, never a 303**: a redirect chain that began at the provider does not
  carry the `SameSite=Strict` session cookie. For the same reason the flow cookie stays `Lax`.
- **A failed sign-in, link or re-authentication answers through `failure()`, refused route input included.** A second
  shape tells an attacker which check failed. Test: "fails alike for an unknown provider". Two answers differ: 400
  `BAD_ORIGIN` when the own origin cannot be read, and 404 on the link routes for an unknown provider or without an
  `IdentityStore`.
- **An outage is thrown and audited as `strategy_error`, a failed check as `invalid_credentials`.**
- **`gate()` repeats the linking decision of the core on purpose**: the core applies the global switches, `gate()` adds
  the provider's own. Test: "per-provider linking switches against the core (D5)".
- **An error message names the check or the config key, never a token, a code or a secret.** Messages of
  `options/options.ts` carry no configured value either.
- **The env comes from `appEnvOf(config)`, not from `Configuration.Env`**, which falls back to development when none is
  set and would allow `http` in production. Test: `test/sr16-env.test.ts`.
- **Back-channel logout has no rate limit and its hook cannot refuse**: a refused logout token leaves a session alive
  that the provider has ended. Tests: "mounts no limit under a global floor", "a refusing hook".
- **`OidcController.ts` keeps its imports for side effects.** The controller scan loads that file only; without them
  the logout extension and the strategies are not registered. Test: `test/controller-scan-hooks.test.ts`.
- **`AuthnService` and `AccountLinkService` are taken by the request that needs them (`@LazyInject`), not at boot**: an
  app may lack their stores. Test: "the controller boots and a login starts where the AuthnService cannot be built".

## Where a change reaches further

- A request header a flow reads goes into `FLOW_HEADERS` of `src/args.ts` with its length limit: `@FlowRequest()` builds
  the whole `OidcRequest`, an action reads nothing of the request itself.
- `oidc:<name>` and the mapped subject are stored in `authn_identity`: another form signs nobody in until the links are
  migrated. `MAX_SUBJECT_LENGTH` and `MAX_EMAIL_LENGTH` in `claims.ts` are its column widths.
- `validateIdToken` and `validateLogoutToken` check signature, `iss`, `aud` and times separately: change both.
- A config key: `contracts.ts`, `options/schema.ts` (`PROVIDER_MEMBERS` too), `buildProvider` in `options/options.ts`,
  which copies each member by name, `test/support/oidc-config.ts`, docs page 02. A preset: also `presets.ts`, the schema
  branches, `test/fixtures/discovery`, docs page 03.
- `src/contracts.ts` is in the API snapshot (`etc/authn-oidc.api.md`) and imports only `@spinajs/authn/contracts`.

## Old patterns

They break the rules of `using-log`, `using-di`, `using-http` and `shared-helpers`. Do not copy or extend them:
objects that wrap `this.Log`, classes that take a deps object or a log (`OidcBackchannelLogout`, `OidcRpLogout`),
functions that take `http` or `jwks`, `origin.ts`, the caches in `discovery.ts` and `jwks.ts` (util has
`RefreshingCache`), `DI.get` in `rate-limits.ts`, `OidcAnswer`, `OidcResponse`, the re-exports in `support.ts`.
