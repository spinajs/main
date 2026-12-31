# @spinajs/authz-abac

For editing this package. Behaviour and API: [docs/authz-abac/README.md](../../docs/authz-abac/README.md). Read
[01-abac-model](../../docs/authz-abac/01-abac-model.md) before changing a reload or a vote. A mistake here allows what
a policy denies, or denies everything of a domain.

## Test

From `packages/authz-abac`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- `test/support/db.ts` runs a suite on SQLite and on Postgres (`127.0.0.1`, `ORM_TEST_POSTGRES_PORT`, default 15432).
  Without a server the Postgres half is skipped with a warning; `L2_REQUIRE_PG=1` makes it fail.
- Pass `model: 'abac'` to `fakeModelInitContext`. Under its default name `policiesCheckSeconds` is undefined and the
  store check runs without a pause, which repairs a missed reload before the test sees it.
- `test/stores/policy-record.test.ts` starts a process that imports the compiled `lib/`: rebuild this package first.

## Invariants

- **Keep a snapshot only when it was read outside every transaction.** Inside one, a read answers its own check and is
  dropped: it can hold rows that are rolled back.
- **Never wait for the shared reload inside a transaction.** It can be queued behind the savepoint of the waiting
  check.
- **Read the stores' versions before the policies** and carry them on the snapshot. The other way round, a write
  during the load gets the new version and is never loaded.
- **Adopt by `generation`, and never reset it**, also not in a second `init()`. Loads of an earlier life land late.
- **A failed load is an error of the check, never an empty policy set.** An empty set drops every deny.
- **While a load is due, `applies()` answers true for every pair.** A new deny can concern a pair that had no policy.
  After a failed load the last good index routes, so other models' pairs keep working.
- **What cannot be decided goes against the permit.** A deny that needs the row holds (`needs_subject`), a permit that
  needs it gives nothing, and an unread `scope.*` in a permit makes the vote indeterminate.
- **One vote has one field set for all its rows**: the union of the permits that hold everywhere, or without one the
  intersection of all.
- **`validate()` loads a policy the way `read()` does.** Every check of the load belongs in `loadPolicy` or
  `PolicyIndex`, or one stored row fails each reload.
- **Log the class of a store error, never its message**: a parse error quotes a policy.
- **The change log holds a policy as a read of the row returns it** (`recordToPolicy`). Replay compares the two.

## Where a change reaches further

- **A new policy field** goes into both `POLICY_KEYS` (`model/policies.ts`, `admin/handler.ts`), `PolicyFields`,
  `PolicyRecord`, `policyToRecord`, `recordToPolicy`, `versionKey`, a migration, and `policyTerm` in `ir.ts`. Left out
  of `versionKey`, a change of it that no message announced is never loaded. A text field also needs its width in
  `COLUMN_WIDTHS` (`stores/db.ts`) and in `fitsColumns` (`admin/handler.ts`).
- **A policy target or condition rule** also changes `listPlan`, `summarize` and `ir.ts`, which decide it on their
  own.
- **Relation, caveat and opaque names in `ir.ts`** are read by `authz-replay` (`src/abac/splicer.ts`) and end up in
  the hash of the policy IR.
- **`src/contracts.ts` is frozen**: ask first, then `npm run build` and `node scripts/api-snapshot.mjs --update` from the root.
- **Constructors and options**: applications build `AbacModel`, `ConfigPolicyStore` and `AbacContributor` with `new`,
  so these must work without DI. The configuration of `teams` ships two deny policies.

## Old patterns

They are being replaced. Do not copy or extend them; `using-di`, `using-log` and `shared-helpers` have the rules:

- The `schemas` map in `model/schema.ts`: keep state in a field of a service. `namespace/schema.ts` of `authz-rebac` is
  nearly the same file, so change both.
- `new DbPolicyStore()` and the two fixed names in `storesFromConfig()`: a store named in configuration is a class in DI.
- `requirePolicyTransaction()`: use `requireTransaction()` of `@spinajs/authz-orm/records`.
- `engineLog()`: use a `@Logger` property. `@spinajs/log-common` may be added to the dependencies.
- `AbacModel` answers checks and also reloads, retries and polls: put nothing more about loading into it.
- `fieldOf()` in `admin/handler.ts` reads the field from the error text: let a new error carry its field.

## Stays as it is

- No class shared with the role reload of `authz-rbac`: the two load in different ways, and one class would be longer.
- The default constants of the model: they also serve a model that is built with `new`.
