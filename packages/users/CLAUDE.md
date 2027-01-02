# @spinajs/users

For editing this package. Behaviour and API: [docs/users/README.md](../../docs/users/README.md). Read
[User actions](../../docs/users/03-user-actions.md) before changing `actions.ts` and
[Identity and password stores](../../docs/users/07-identity-and-password-stores.md) before changing `identity/`. A
mistake here leaves half an account behind, mails the wrong address or lets a switched-off account act.

## Test

From `packages/users`, one file or one test:
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 --file test/support/one-storage.ts test/<file>.test.ts --grep "<name>" --bail`.

- Without `--no-config` a `spec` glob adds every test file. There are two configs: `npm test` runs `test/http/` in a
  process of its own (`.mocharc.http.json`). `one-storage.ts` keeps one `AsyncLocalStorage`; without it each boot
  makes every later test slower.
- `registerUsersTestHost()` in `before`, `bootUsersDb()` and `seedUser()` (`test/support/users-db.ts`) give a sqlite
  database with the authz host. `password-service.ts`, `session-issuer.ts` and `token-service.ts` record their calls.
- Put `useKitConfiguration()` before the conformance suites of `authn-testing`, or they get the configuration of an
  earlier file. Never leave a `Configuration` registered: later files boot on it.
- `password-store-dialects` and `identity-conformance` skip a PostgreSQL, MySQL or MSSQL that does not answer, with a
  warning only. `C1_REQUIRE_DB=1` makes that a failure: set it when you change SQL in `identity/`.
- `shipped-config` and `principal-factory` also read `lib/`: run `npm run build` first (`npm test` copies no templates).

## Invariants

- **Outside this package a user is `user:<Uuid>`, built with `userRef()`**, never the numeric `Id`, which is hidden.
- **The identity, password and address classes, the hooks and the queue listener read and write through `runAsSystem`.**
  The caller at login or reset is anonymous, and the model may be scoped (`identity-system.test.ts`).
- **Read `IsBanned` only after `populate('Metadata')`.** The ban is a metadata row: without it the getter answers
  `false`. Ask `canAct()`, which throws instead: "refuses to answer for a user read without its metadata …".
- **`create()` refuses before it calls a hook, and calls the hooks before it writes.** What a hook changed is checked
  again: "run after a duplicate email is refused …", "… refused by the uniqueness check run again". Give a hook
  plain data (`userView`, `actorView`): the runner copies objects and lists, and passes a class instance as it is.
- **Until the roles are granted a failure removes the row; after that the row stays** and `UserCreatedIncomplete` says
  so: "removes the inserted account and rethrows …", "that fails to invite says the account exists …".
- **An invitation link is in the result of `create()` only**, and no queued mail carries a secret: "SR-09 hands the link
  to the caller only …", "puts the secret of an invite and of a reset only into the mail sent at once …".
- **`users.Password` is a hash or a marker that starts with `!`** (`'!none'`, authn-local's `'!expired'`). `get()`
  answers `'!none'` and `''` as `null`, any other value as stored: "reads a stored hash and a marker verbatim".
- **`UserPasswordStore.set` is one conditional statement.** `undefined`, `null` and a string as `expected` mean three
  things, and MySQL may count only changed rows: "lets exactly one of eight parallel conditional writers win", "keeps
  undefined and null apart …". Its errors name the class only: a driver error holds the hash.
- **Single-statement writes of the row go through `User`, not the driver**, so write observers see them
  (`model-writes.test.ts`). The password is the exception.
- **`findByLogin` folds as the throttle of authn-local does** and answers `null` when two accounts match equally well.
  `display().email` must find the same account again. Pinned in `identity-store.test.ts`.
- **A new `Email` voids every mailed secret twice, before and after the write**, clears `EmailVerifiedAt` and ends a
  pending change: "a secret issued while the address is being written …". Write `Email` only with `updateUser()`.
- **`requestEmailChange()` answers the same for a taken address** and tells its holder: "answers alike for an address
  another account holds …". A throttled request puts the earlier address back only if nobody ended it meanwhile.
- **`storePendingEmail()` emits no `UserMetadataChange`, and `UserCreated.Metadata` is always empty.** Both would put
  account data on the queue. No test holds either.
- **`deactivate()` drops the invite marker before it writes `IsActive`, and writes it also when it reads `false`**:
  "loses to a deactivation racing the redeem …". The marker counts only as a stored boolean `true`.
- **A failed session or token revocation reaches the caller.** The ban is stored by then: "propagates a revocation
  failure". `UserPasswordStateHook` is the other way round: it logs the error class and never throws.
- **A reserved metadata prefix goes in `USER_RESERVED_METADATA_PREFIXES`.** One list decides what the generic API
  refuses and what a dehydrated user hides. Keys are folded first, as a collation matches variants (`reserved-metadata`).
- **A taken address costs the registrar one password hash**, as a new account does: "does the hash work …".
- **`QueueAuthnEventListener` stays silent for `listener_failed` and `hook_error`**: the password was not wrong.
- **An event constructor works without arguments**, as `consume()` builds it empty: "user events resolve without …".
- **The bootstrapper registers a default only when nobody registered that token before**, in any import order:
  "application override wins …", "registered before the bootstrapper runs, is kept and resolves".
- **The `Orm` field of a store or CLI command looks unused and is not.** It boots the ORM for a process that resolves
  nothing else (`v3/identity-store-boot`, `cli`).
- **`./queue` and `./workflow` stay entries of their own**: each registers a factory on import and needs an optional
  peer. In both an agent, or a user that may not act, becomes `UNATTENDED`, and an error of the store is thrown.

## Where a change reaches further

- **An action, its actor or its error**: `users-http` calls them all and maps the codes; docs 03, 04, 05 and 06.
- **A new event**: its route in `src/config/users.ts`. Without one it goes to `queue.default`, as `UserCreated` does.
- **A new purpose of a mailed secret in `authn-local`**: `MAILED_SECRETS` in `actions.ts`, which no test compares.
- **`foldedLogin`**: a copy of `normalizeLogin` in `authn-local/src/strategy.ts`. Nothing compares the two.
- **A new sign-in method**: `INTERACTIVE_METHODS` is an allow list. Until the method is named there, it gives no role
  switch, impersonation or credential administration.
- **A permission in `UserResourceAdapter`**: the config of `users-http` has the other half of `users:*`.
- **`UserAccountStatusSource`**: the last-holder check of `authz-rbac` and the account guard of `users-http`.

## Old patterns

They break the rules of `using-di`, `using-configuration`, `using-log` or `shared-helpers`. Do not copy or extend them:

- the loose functions of `actions.ts` with `DI.resolve()`, `cfg()` and `hasRegistered()` inside, `accessDomain`,
  `heldRoles`: new logic goes in an injectable class with `@Autoinject`, `@Config` and `@Logger`;
- constructor options that replace a service (`AuthzTargetGuardOptions`, `Deps` of `UserPasswordStore`), classes built
  with `new`, the factories `identityRegistrar` and `authnMailDispatcher`, which take the container;
- `RBAC_USER_MODEL` as a string key (use `USER_MODEL`), `UserMetadataBase._hiddenKeys` (static), and
  `ImpersonationGuardStartHook`, a guard called through a hook;
- `(err as Error)?.name ?? typeof err`: use `errorClassOf` of `@spinajs/exceptions`.
