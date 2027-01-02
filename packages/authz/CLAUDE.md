# @spinajs/authz

For editing this package. Behaviour and API: [docs/authz/README.md](../../docs/authz/README.md).
A mistake here lets someone in or keeps a revoked right alive, in every package above this one. When in doubt, deny.

## Test

From `packages/authz`, one file or one test: `npx mocha --no-config --timeout 30000 --extension ts
--node-option experimental-specifier-resolution=node --node-option loader=ts-node/esm test/<dir>/<file>.test.ts
--grep "<name>" --bail`.

- **`test/host`, `admin`, `hooks`, `cli` and `ported` run the compiled `lib/`**: rebuild this package first, and
  `authz-testing` when you changed it. The other folders import `src/`.
- **`.mocharc.host.json` and `.mocharc.admin.json` give `test/host` and `test/admin` their own process.** A test that
  loads `src/` there registers every default service a second time, and host tests then get the wrong class.
- `.mocharc.stryker.json` is for mutation runs only. `test/contracts/api-snapshot.test.ts` takes minutes.
- **The test configuration fills defaults but never validates.** Test a schema with `childWith()` or `violationsOf()`
  (`test/host/support.ts`), an admin command with `adminDomain()` (`test/admin/support.ts`).

## Invariants

- **Store a decision only in the generation it was read in** (`engine/cache/`), or an old answer outlives a revoke.
- **Build a cache key before the first await.** The caller may change the principal while a model reads.
- **A field added to `PRINCIPAL_FIELDS` or `AUTHN_FIELDS` is written by `state()` or `authnState()` too**
  (`engine/cache-key.ts`). Without it two principals share one cached decision. Only `identity` is left out.
- **What cannot be known is not cached, and an unreadable change clears everything** (`['*']`). Never drop one.
- **A model that throws, times out or answers nonsense gives an error vote.** Skipping it would drop its denies.
- **UNKNOWN is `undefined`, never `false`, until the evaluation ends.** A `not` around `false` grants. For the same
  reason a missing ref becomes FALSE, or TRUE under an odd number of `not`.
- **Recognise `SYSTEM` and `UNATTENDED` by identity.** Any other principal of type `system` is a forgery.
- **A nested check hands its tags, expiry and faults to the decisions above it** (`nest`, `nestExpiry`, `restOn`).
- **The request scope keeps settled reads only.** A shared promise deadlocks when savepoints take turns.
- **Pipeline steps `yield` async values, and `NEEDS_ASYNC` before IO in sync mode**, or `filterNow` starts a read.
- **The answer of an `authz.check` hook is never cached**, and it only narrows.
- **Subscribe to the bus before the models load** (`host/service.ts`), and keep what arrives until the boot ends.
- **No defaults inside the `authz.domains.<name>` schema.** A default there stops inheriting from the parent.
- **Admin permission checks are fresh and unconditional.** A command has no row to evaluate a residual against.
- **The admin guard and every check of what a handler wrote run inside the transaction.** After the commit, only log.
- **Call `authzStorage()` each time and `runWithPrincipal()` to switch.** It drops the outer decision and `Unscoped`.
- **An error property that must not reach the client is not enumerable**: `@spinajs/http` copies the others.

## Where a change reaches further

- **`contracts/` and `conditions/contracts.ts`**: no decorators, no DI calls, imports from few packages
  (`boundary.test.ts`). A changed declaration, constant value or doc comment needs `npm run build`, then
  `node scripts/api-snapshot.mjs --update` from the root.
- **`engine/evaluate.ts`**: the SQL of `authz-orm` must give the same rows, and `authz-testing/src/filter-eval.ts` is a
  second evaluator on purpose. Change all three and the shared behaviour specs.
- **`conditions/compiler.ts`**: `authz-ir` compiles caveats with it, so `authz-verify` and `authz-replay` follow it.
- **`AdminGuard`, `AdminContext`, store constructors**: applications write own guards and create stores with `new`.
- **`resourceKey`, `principalKey`, `canonical`, `inputsHashOf`**: the DB stores and the decision log keep them. A new
  form loses old rows and breaks replay.
- **A new default service in the root**: `ROOT_CREATED` in `authz-testing/src/host/support.ts`, or tests share it.

## Old patterns

They are being replaced. Do not copy or extend them; `using-log`, `using-configuration`, `using-di` and
`shared-helpers` have the rules:

- `engineLog()` and flags for "warn once": use a `@Logger` property of the class and `log.warnOnce()`.
- Functions that find a service through `ctx` or a container (`changeLog()`, `requireAdminService()`,
  `assertAdminPermission()`): inject it, or resolve it from the container of the domain where it is used.
- State of the module: `inits`, `users`, `usedCaches` in `host/service.ts`, the `WeakMap`s of `admin/refusals.ts`,
  `batchSchemas` in `admin/scope-attributes/handler.ts`. Use a private field of a service.
- `cfg` of `Env` in `admin/admin.ts`: read the `@Config` fields. `isProduction()` of `host/env.ts`: use the one of
  `@spinajs/configuration`.
- Own copies of shared helpers: `Bounded` is `BoundedMap`, `once` of `engine/support/misc.ts` is `once`, `payloadKey` is
  `stableStringify`, `LruDecisionCache` repeats `LruTtlCache` (all `@spinajs/util`), `thrownError()` is `toError()` of
  `@spinajs/exceptions`. There are three set-ups of Ajv: do not add a fourth.

## Stays as it is

Checked and left on purpose. Do not report or "repair" these:

- `currentPrincipal()`, `authzStorage()`, `runWithPrincipal()`, `authz()` stay functions: a model method or a query hook
  has nothing injected, and a service that kept the storage would answer `UNATTENDED` without an error.
- `Authorizer` stays one class: a split adds lines and gives no second user.
- The ids of generations and principals are unique in the process, not per engine: a request scope that began under one
  engine must not match a rebuilt one.
- The buffer of `DecisionLogTap`: `BatchQueue` would drop records that arrive after the shutdown.
