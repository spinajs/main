# @spinajs/authz-testing

For editing this package. Behaviour and API: [docs/authz-testing/README.md](../../docs/authz-testing/README.md).
The other authz packages prove their security with this kit. A check that is too weak here stays green in all of them.

## Test

From `packages/authz-testing`, one file or one test:
`npx mocha --no-config --extension ts --node-option experimental-specifier-resolution=node
--node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- `test/e2e` and `test/conformance/replay-agreement` run the compiled `lib/` of this package: rebuild it first.
- The Postgres half of `test/e2e` skips itself when no server answers on port 15432 (`ORM_TEST_POSTGRES_PORT`): read
  the skipped count. `L2_REQUIRE_PG` has no effect here.

## Invariants

- **A fake never allows what the real class refuses.** Stricter is a limit to document, looser hides a hole in an app.
  Read the real one before a change: `authz-rbac/src/model`, `authz-orm/src/relations.ts`, `authz-rebac/src/model`.
- **`evaluateFilter` (`filter-eval.ts`) shares no code with the engine's `evaluateResidual`.** It is the oracle for
  "check equals filter"; with shared code both would be wrong together. Change the two in one PR.
- **`src/` never imports authz-rbac, authz-abac, authz-rebac, authz-orm or authz-http.** They test with this kit, so it
  would be a cycle. `model-shapes.ts` copies their shapes and commands for this reason: change it together with them.
- **A new conformance check comes with a dishonest implementation in `test/conformance/broken.test.ts`** that it
  catches. A check that saw only refusals must fail as vacuous.
- **Conformance contexts use `CONFORMANCE_NOW`, and random checks go through `property()`** (`conformance/common.ts`),
  which keeps the failing message and prints the seed to replay.
- **`SYSTEM` and `UNATTENDED` are re-exported, never copied** (`packages/authz/CLAUDE.md` says why).
- **A root class that the host creates during a test belongs in `ROOT_CREATED`** (`host/support.ts`), or the instance
  stays in the root container after `uninstallHost()`. Harness code writes config only through `setConfig`, which
  undoes it after the case.
- **In `src/behaviour` a rule number is a contract.** A new rule gets the next `Bnn` and its text in `rules.ts`. One
  file defines it with `fixture()`, every other file adds parts with `extension()`; a second definition throws.
- **A spec file runs only when a catalogue lists it**: `catalogue.ts`, `catalogue-lanes.ts` or `catalogue-models.ts`.
- **Name a new part in a runner in the same PR** (`runBehaviour([...])` in the tests of the package that owns it).
  Nothing reports a part that no runner names.
- **`facets` decide whether a part can run, `lanes` is only a label.** A part with a missing facet is pending under a
  bare id and fails under `Bnn.part` or `strict`.
- **A spec imports no lane package.** It augments `LaneHandles`; the harness that runs the part fills the handle.
- **Give an `agree` or `accessibleAgree` step a neighbour that is allowed with fixed ids.** Both compare two answers of
  one system, so a system that denies everything passes them.
- **An expectation must be able to fail.** `validateCase` cannot look into `do` steps: there `{}` and `[]` match any
  object or array, and `{ selects }` in `handled` or `checkKept` is ignored. Give a boot case a `message`: every wiring
  mistake is an `AuthzConfigError` too.
- **Write `$domain` in expected messages.** A world's root is `root` in the engine harness, `test` in `hostHarness`.
- **Give a world a `now` when something in it expires.** A harness returns the `KitWorld` it runs, not a copy.

## Where a change reaches further

- **A `World` key, a step or a handle**: `hostHarness`, the engine harnesses in the tests of authz, authz-abac and
  authz-rebac, and the harness of each package that runs the part.
- **A stricter conformance check or fake**: run the conformance test of authz-rbac, authz-abac and authz-rebac.
- **`testHost`, `hostHarness` and the fakes**: more than 25 packages test with this kit, also `users`, `email` and
  `telemetry`.
- **`src/rebac.ts`** is frozen in `scripts/api-snapshot.json`.

## Old patterns

They are being replaced. Do not copy or extend them; `using-di`, `using-testing` and `shared-helpers` have the rules:

- `ROOT_CREATED` and `installed` in `host/support.ts`: use `snapshot()` and `restore()` of the container, as
  `createTestApp()` of `@spinajs/testing` does. Until then a new root class still goes into `ROOT_CREATED`.
- `host/configuration.ts`: use `configurationOf` and `configurationViolations` of `@spinajs/testing`.
- `test/support/db.ts`, a copy in each package: do not write another one.
- `ManualClock` in `recording.ts`: use the one of `@spinajs/util`.
- `FakePermissionRegistry`: use `PermissionRegistryImpl` of `@spinajs/authz`.
- The `WeakMap`s `STASH` and `VARS` in `src/behaviour`, keyed by the session: use a typed field of the session.
- Parts that no package runs: `rule-worlds.ts`, `B06-check-filter-rules`, `B44-rules-sql`, `B40-canvas` with
  `fixtures/canvas-c6`, the facets `sql` and `canvas`. Add no case to them.

## Stays as it is

- `RecordingChangeBus.publish()` rejects when a subscriber throws, so a test sees the error.
- `TestConfiguration` checks no schema. A test of a schema boots a real `Configuration`.
