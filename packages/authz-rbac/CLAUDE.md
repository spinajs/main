# @spinajs/authz-rbac

For editing this package. Behaviour and API: [docs/authz-rbac/README.md](../../docs/authz-rbac/README.md).
A mistake here gives access that nobody granted, or locks the administrators of an application out. Checks, lists and
row level security answer the same question in three code paths, and a difference between them raises no error.

## Test

From `packages/authz-rbac`, one file or one test: `npx mocha --no-config --extension ts
--node-option experimental-specifier-resolution=node --node-option loader=ts-node/esm test/<path>.test.ts
--grep "<name>" --bail`.

- `bootDb` (`test/support/db.ts`) runs a suite on SQLite in memory and on Postgres at 127.0.0.1:15432, some also on
  MySQL at 13306. An unreachable server skips its suite: read the skipped count. `L2_REQUIRE_PG=1` makes a missing
  Postgres fail; a missing MySQL only skips.
- `TestRbacModel` in `test/admin` is a stand-in. Test a guard rule about sets, implied roles or denies with
  `rbacAdminHarness`, which runs the real model (`*.rbac.test.ts`).
- `test/cli/discovery.test.ts` reads the built `lib/`: build this package first.

## Invariants

- **A deny is never narrowed.** Ceilings, rules, tags and unusable memberships drop permits only.
- **A new condition on a grant goes into the checks and into the lists**: a step or `model/ladder/checks.ts`, then
  `model/list/support.ts`, `model/list/plan.ts` and `plan/rls.ts`. One left out shows rows that a check denies.
- **A list refuses what it cannot express.** `rbacListSupport` gives a reason, `rbacListPlan` throws. No approximation.
- **Whatever an answer rests on lowers `validUntil`**, refused candidates too: an expiry sends the cache no change.
- **An unreadable `expires_at` is never "no expiry".** Select it through `withExpirySet`, read it with `expiryOf`,
  filter with `whereLive`. A check throws; in SQL (`plan/live.ts`) the grant ends and the deny stays.
- **`AssignmentCache` keeps settled rows only**: the rule on settled reads in `packages/authz/CLAUDE.md`.
- **A failed role reload keeps failing votes.** The last good roles would keep granting what was just removed.
- **Handlers and guard take the removed rows from `plannedRemovals` only**, so the guard judges the rows that go. For
  a new command kind the compiler asks for an entry in `GUARDED`, but `plannedRemovals` answers "none" in silence.
- **Read subject tags before the rows change, call `refreshMemberships` after**, in the same batch transaction. In the
  other order a former member keeps a cached permit.
- **Admin code never injects `AuthzService`.** The service resolves `AuthzAdmin` while it boots, and one handler serves
  several domains: use `ctx.authz` and `adminContainer(ctx)`.
- **`AdminAssignmentStore.find` without a page returns every match.** The guard and `plannedRemovals` count on it.
- **A DB store write is `requireTransaction`, rows, `bumpVersion`, `logChanges`**, in this order.
- **A batch transaction starts with the update of `authz_version`**, the lock of the domain. A read before it is stale.
- **Subject keys, tags (`,a,b,`), link hashes and `$authzDate` JSON are stored.** A new format needs a migration.
- **Files in `cli/commands` import no module that declares a model.** Every `spinajs` run imports them, and
  `migrate-up` then asks for the RBAC tables. Records are imported in `prepare()` of `cli/base.ts`.

## Where a change reaches further

- **`model/roles.ts`, `model/grants.ts`**: `admin/role-index.ts` answers the same for the guard, without an `RbacModel`.
- **What a grant, role or rule means**: `ir.ts`, which `authz-verify` proves and `authz-replay` re-evaluates, and the
  conformance cases in `packages/authz-testing/src/conformance`.
- **`AssignmentRecord`, `RuleRecord`, `subjectToColumns`**: `authz-replay/src/rbac` rebuilds old state from their rows.
- **A new refusal code of guard, handler or `AuthzAdmin`**: add it to `authz-http/src/admin-refusal.ts`, else 400.
- **Exports that look internal are used outside.** `users`: `assignmentHoldersQuery`, `compileRoles`, `RoleGraph`.
  `users-http`: `guardSwitches`, `loadTokenRoleRules`. `teams` and packages in other repositories: `loadRoleIndex`,
  `honoured`, `rowsUpward`, `subjectKeyOf`; keep their signatures.
- **`DefaultAdminGuard` and `RbacAdminReader`**: applications subclass them. A changed public method,
  `kinds` or the protected `log` breaks them.
- **`src/contracts.ts` is frozen**: ask first, then `npm run build` and `node scripts/api-snapshot.mjs --update` from the root.

## Old patterns

They are being replaced. Do not copy or extend them; `using-di`, `using-configuration`, `using-log` and
`shared-helpers` have the rules:

- Functions that find a store through `ctx` or a container (`roleIndex()`, `assignmentStore()`), and the wiring functions
  `registerRbacStores()`, `rbacStoreNames()`: a service finds the stores, in the container of the domain.
- `batchRoles` in `admin/role-index.ts`, `versionRows` in `admin/db/backend.ts`: state of the module. Use a private field
  of a service.
- `DefaultAdminGuard` as one class with six jobs: put a new rule into a file of its own that the guard calls.
- `floor()` and `refuse()` of the config stores: a new check of a type or range goes into `stores/schema.ts`. The check
  for an invalid `Date` stays in code, a schema cannot see it.
- The keyset pages written out in each store: use `paginate()` (`using-orm`), with a count where the total is needed.
- `engineLog()`: use a `@Logger` property. Sets and flags such as `warnedRoles`: use `log.warnOnce()`.
- `refuseCycles` in `model/roles.ts`: use `findCycle` of `@spinajs/util`. `DI.get(Orm)` in `cli/base.ts`: use
  `this.Container.get(Orm)`. The symbol `TOKEN_ROLE_EXTENSION` in `token/extension.ts`: use a typed field.

## Stays as it is

- The fixed order of the `RbacExtension` list, no plugin list in DI: token roles must come last.
- The checks of the guard, `plannedRemovals` and the membership functions are functions, not services: they work on what
  they are given, and the guard alone decides their order.
- `RbacModel` reloads its roles itself, and `DbLinkStore` finds the assignment store when it needs it.
