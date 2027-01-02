# @spinajs/authz-rebac

For editing this package. Behaviour and API: [docs/authz-rebac/README.md](../../docs/authz-rebac/README.md). Read
[01-rebac-model](../../docs/authz-rebac/01-rebac-model.md) before changing the walk and
[06-conditional-tuples](../../docs/authz-rebac/06-conditional-tuples.md) before changing a caveat. A mistake here
gives access through a relation nobody granted, or shows it in a list only.

## Test

From `packages/authz-rebac`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- `test/support/world.ts` holds the namespaces and tuples most suites share; `test/support/caveat-world.ts` the same
  with caveats. `namespace/compile.test.ts` pins the hash of the first, so a changed namespace changes that test.
- SQL suites use SQLite and pglite. `plan/rls-conformance.test.ts` and parts of `stores/` need Postgres
  (`ORM_TEST_POSTGRES_PORT`, default 15432) or MySQL on 13306 and are skipped without them;
  `ORM_TEST_POSTGRES_REQUIRED=1` makes a missing Postgres fail.

## Invariants

- **One rule, five answers.** The check (`model/model.ts`), `expand`, `listSubjects`, the list plan
  (`model/filter.ts`) and RLS (`plan/rls.ts`) each walk the rewrites. A new rewrite or subject shape goes into all
  five and into `ir.ts`, a new rewrite also into `collectCaveats` (`namespace/compile.ts`) and `reachFind`
  (`model/filter.ts`).
- **Ask `admitsTuple` before following a stored tuple.** The table can hold tuples the namespaces no longer admit.
- **Unknown is never a permit.** A walk past `maxDepth` or `maxCalls` is an error vote, an undecided caveat a plain
  no-permit (an error would veto other models), and the row filter answers false for both.
- **A result with `cut` is not memoised.** It holds only for the path on which the cycle was closed.
- **A hop costs the same everywhere**: the plan expands with `maxDepth - 1`, because the row's own tuple is the first
  hop.
- **`walk()` keeps settled reads only (the rule is in `packages/authz/CLAUDE.md`), with the model's generation.** An old
  generation answers after a revoke.
- **A caveat enters a list plan only when it answered `allow`**, and such a plan is valid until `now`, so never
  reused. RLS and session keys take no conditional tuple: the database has no request to read.
- **`subjectKey`, `tupleKey` and `caveatKey` are stored**, the last two as a hash. Changing their text orphans every
  row.
- **`canonical()` in `namespace/compile.ts` leaves out what a schema does not use.** The hash of an unchanged schema
  stays, and cached decisions with it.
- **`writeIn` removes before it adds and inserts under a savepoint.** Postgres aborts the whole transaction on a
  duplicate key otherwise.
- **Batches go through `captureBatch`.** Write capture refuses a statement over more rows than
  `db.WriteCapture.MaxRows`.

## Where a change reaches further

- **The walk or a caveat rule**: `packages/authz-ir/src/eval/check.ts` is the same walk for the verifier, and
  `ir-agreement.test.ts` compares the two.
- **`src/contracts.ts` is frozen**: ask first, then `npm run build` and `node scripts/api-snapshot.mjs --update` from the root.
- **A member of `TupleStore`**: applications subclass it, so give it a default. `reverseMany`, `reverseTuples` and
  `caveatsOn` do that.
- **Columns or key formats of `authz_rebac_tuple`**: `rebac.tuples`, the generated RLS policies in the database, and
  `authz-replay`.
- **Arguments of `rebac.rls`**: the policies already in a database keep the old SQL until they are generated again.

## Old patterns

They are being replaced. Do not copy or extend them; `using-di` and `shared-helpers` have the rules:

- The `schemas` map in `namespace/schema.ts`: keep state in a field of a service. `model/schema.ts` of `authz-abac` is
  nearly the same file, so change both.
- `new DbTupleStore()` and the two fixed names in `storeFromConfig()`: a store named in configuration is a class in DI.
- `RebacModel` also holds the walk of the check: put nothing more about one check into the model.
- `requireTupleTransaction()`: use `requireTransaction()` of `@spinajs/authz-orm/records`.
- The listener set of `MemoryTupleStore`: use `ListenerSet` of `@spinajs/util`.

## Stays as it is

- No base class for the walk of the check and the walk of the list: they answer different questions.
- `fieldOf()` in `admin/common.ts` reads the field from the error text: only the field name of an error rests on it.
