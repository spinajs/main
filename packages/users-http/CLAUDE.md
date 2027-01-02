# @spinajs/users-http

For editing this package. Behaviour and API: [docs/users-http/README.md](../../docs/users-http/README.md). Read
[Setup and access](../../docs/users-http/01-setup-and-access.md) before changing a route and
[Account guard](../../docs/users-http/08-account-guard.md) before changing `AccountGuard.ts`. `@spinajs/users`
changes the accounts, so its guide applies too. A mistake here shows an account to the wrong caller or locks out the
last administrator.

## Test

From `packages/users-http`, one file or one test; none needs a live service:
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`.

- Users, authn-http and authz-http come from their compiled `lib/`: rebuild the one you changed. `contract-coverage`
  reads the built `manifest.fragment.json` of this package and of `authz-http-admin`.
- A handler called directly: `registerAdminWorld()` and `bootAdminWorld()` of `test/support/admin-world.ts`, which seeds
  two administrators because the account guard refuses to leave none. `passLifecycleGates()` stubs fresh
  authentication and the credential rule; end with `sinon.restore()`.
- A real request: `startUsersHttpApp()` of `test/support/http-app.ts`. `ownedCache()` drops what the suite resolved.
- `withHook(hook, work)` registers a hook for one test, because `Hooks` reads its hooks once.

## Invariants

- **The order on delete, deactivate and ban is fixed:** a user as the caller, fresh authentication, the row and the
  permission, the credential rule, the account guard, the write. `lifecycle-guard.test.ts`: "needs fresh authentication
  first …", "… through the guard (403 forbidden), before the account guard".
- **Activate, unban and restore ask neither fresh authentication nor the credential rule**: "leaves activate, unban and
  restore as they were …". They give access back.
- **A changed `Email` or `Login` passes its gates before the account guard, the role dry run and the uniqueness check**:
  "… nothing is granted, no address is probed". Equal values and a role-only change pass without: "is not asked for a
  role-only change or values sent unchanged".
- **The caller's own `Email` stays pending; the one of another account moves at once.** `email-change-pending.test.ts`:
  "answers EmailPending …", "a throttled request answers 429 …". An enrolled caller is asked for a recent second
  factor first: "with an old login hears about the second factor before a wrong password".
- **The role batch runs twice: as a dry run before the row is written, then for real.** Both share no transaction, so a
  failed second run puts `Login`, `Email` and `EmailVerifiedAt` back: "is put back, the verified mark included …".
- **Fresh authentication runs in the handler, not as a policy.** http runs all policies at once, so a refused caller
  would still have a password checked and counted. No test holds the place.
- **`reauthPassword` is read from `req.body`.** So `@Body()` must not name it `sensitive`, its DTO stays open, and the
  copy in the update DTO is dropped: "drops reauthPassword from the DTO …". `no-secret-echo.test.ts` holds the 400s.
- **`@Access` decides the type; a conditional grant is decided again on the row.** `userRowFor` does that,
  `everyUserRow` and `requireEveryUser` refuse such a grant: "is refused the list rather than listing everyone".
- **For a conditional grant a missing row answers 403 like a refused one**, for an unconditional one 404: "is refused an
  unknown user the same way, so it cannot probe for accounts". `addressedMetadata` refuses before it looks.
- **Every row is read as SYSTEM and through `userModel()`**, in the admin controllers never with a static of `User`
  (`no-direct-user-statics.test.ts` reads their source text).
- **A filter or sort on a field that the grant does not read answers 400**, in nested groups too; only the default sort
  is free (`admin-list-hidden-fields`). The list keeps its page limit ("caps the page size …") and its `select('*')`:
  the join would narrow the columns.
- **`SESSION_CALLER` goes in `also` of `@Access`, never in a `@Policy` beside it**: two policy groups are an "or".
  "every route has one policy group, the @Access one …".
- **Sessions are named by handle, never by id**, and the route publishes `session.revoke` itself, because the issuer
  audits nothing: "audits the revoke with the admin as actor and the handle, never the session id".
- **The invitation link is answered once and uncached**, and is in no event, log line or job: "SR-09 audits …".
- **The last-holder rule counts only an answer of exactly `true`.** A status source that is missing, throws or answers
  something else gives no witness, so the account stays (`account-guard-status`). The target is judged by its row, not
  by the source. "does not judge an action run as SYSTEM …".
- **The import of `account-disable-hook.js` in `Users.ts` and `Security.ts` stays.** An application reaches this package
  by the controller scan and may never load `index.ts` (`controller-scan-hooks.test.ts`).
- **Here a reserved metadata key does not exist.** Read, update and delete answer the 404 of a missing entry, and the
  key of the stored row is checked too, as a collation matches variants: "answers an update of a reserved entry exactly
  like one of a missing entry", "collation twins".
- **A metadata entry is found by id or by key, never by both at once**: "updates by id without touching an entry
  whose key is that number". Its owner comes from the addressed user: "forces ownership …".
- **`metadata/:key` is declared before `:user/metadata`**: "returns an own entry whose key is "metadata"".
- **A token offer never exceeds `POST /user/tokens`, and an error answers 500 with nothing offered**
  (`user-token-offers`). The profile policy is found by name: an import of authn-token would register its strategies.
- **`CurrentUserArg` is found by http through its class name**, which `@CurrentUser()` holds as text.

## Where a change reaches further

- **A route**: the lists in `route-contract-access`, `openapi` with its snapshot (`UPDATE_SNAPSHOTS=1`) and
  `rate-limits`, the count in `contract-coverage`, the tables in `README.md` and docs 03, 04, 06, 07, 09 and 12.
- **The schema names `InviteLink` and `IUserMetadataEntry`**: the `@returns` tags name them.
- **`users:*` in `src/config/users-http.ts`**: users declares `users:credentials` with the same type in
  `UserResourceAdapter`, and its shipped roles hold `users:*`.
- **`authz.admin.guard`**: `AdminGuard` of authz-rbac reads the same switches through `guardSwitches`.
- **`FreshAuth`, `FreshMfa` and the failure answer** belong to authn-http; its session and password admin routes run the
  same credential action as the routes here. Keep their order and codes alike.

## Old patterns

They break the rules of `using-di`, `using-http` or `using-configuration`. Do not copy or extend them:

- functions that call `DI.resolve()` or read `DI.RootContainer` (`fresh-auth.ts`, `token-offer.ts`, `user-roles.ts`,
  `users-access.ts`, `sessionIssuer` in `Security.ts`): use an injectable class and `@LazyInject`;
- functions that take `req` or the controller (`freshAuthRefusal`, `ownMetadata`, `refuseHiddenFields` with
  `authzStorage()`): use a route argument; the `null as unknown as IRoute` cast;
- `withCredentialAdmin`, `asActionRefusal`, `asDuplicateResponse`, which catch and convert: use `@HandleException`;
- `hiddenTokenPermissions`, which reads the configuration by hand: use `@Config`.
