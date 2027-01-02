# @spinajs/authz-ir

For editing this package. Behaviour and API: [docs/authz-ir/README.md](../../docs/authz-ir/README.md). A mistake here
moves the hash of every stored policy, or makes a proof or a decision replay say something false about the running
engine.

## Test

From `packages/authz-ir`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
The comparison with the real engines is `test/ir-agreement.test.ts` in `authz-rbac`, `authz-rebac` and `authz-abac`. It
reads this package from `lib/`; run those three after a change in `src/eval` or `src/compile`.

## Invariants

- **The canonical text and its hash are stored data.** `authz_policy_version` is keyed by the hash and every decision
  record names one. A new field is absent when it has its default (as `companions`, `setsWithin`, `companionsHold` and
  `principalTypes` are). New sorting or collapsing in `canonicalize` makes every old record replay as `divergent`.
- **The evaluator answers what the engine answers.** Fix a difference on the side that is wrong, never by loosening
  `irAgreement`. The rules it mirrors are in `authz/src/engine` (ceiling, delegation, combinators) and `RebacModel`.
- **What is not known is `unknown`, never `deny`.** A limit, a partial read, a missing caveat input: under the subtract
  of an exclusion a wrong `deny` becomes an `allow`. A `TupleSource` or contributor that cannot read throws
  (`TupleSourceGap`, `StoreUnreadable`); an empty result means "nothing is there".
- **An answer that met a cycle (`cut`) is not memoised**, and the memo key holds the depth and the deny side: a
  ceiling's `roles` switch off role relations where they permit, not where they deny.
- **A tuple's caveat context cannot set `env.now` or `actor.*`.** It is stored data and must not choose the time or who
  acts.
- **`replayVerdict` settles `unknown` before it compares outcomes.** `divergent` accuses the log or the policy, so new
  missing input goes into `blocked` or `unknowns`.
- **Replay reads in one order**: scan, current rows, `catchUp`, `headOf`, `beforeOf`, and `since` last. Another order
  misses a write or a prune that lands during the replay.
- **Never import `authz-rbac`, `authz-rebac`, `authz-abac` or `authz-testing`**, tests included: they depend on this
  package. `authz` types `toIR` loosely and does not depend on it either.

## Where a change reaches further

- **A new rewrite or source kind**: `ir.ts`, `schema.ts`, `normalizeRewrite`, `validate.ts` (three walks),
  `eval/check.ts`, `eval/expand.ts`, both OpenFGA files, `dsl/rebac-config.ts`, `replay/splice.ts`, and in
  `authz-verify` `graph.ts`, `smt/encode.ts` and a test that compares the engines. Most walks skip a kind they do not
  know without an error.
- **A new field on a relation**: `schema.ts`, `openfga-write.ts` and `openfga-read.ts`, the same two files and test of
  `authz-verify`, and a line in `problems` of `irToRebacConfig` when ReBAC cannot hold it. A new top-level key also
  goes into `parse.ts`, which refuses unknown keys.
- **The signature of a function in `packages/cli/src/authz-ir.ts`**: cli types seven of them by hand, so the compiler
  does not see a change.
- **`replayDecision`, `HistoricalTupleSource` and the contributor types**: `authz-replay` runs them over
  `@spinajs/replay` and serves the tables of `authz-orm`, `-rbac`, `-rebac`, `-abac` and `-fs`.
- **`validateIR` and `parsePolicyIR`**: `compliance` reads the policy file of an app with them.
- **Golden files**: `UPDATE_GOLDEN=1` on `test/impact-golden.test.ts` of `authz-testing` writes `impact-3-3.ir.json`
  here; only then rewrite the `.fga` files with `test/dsl/openfga-write.test.ts`.

## Old patterns

Do not extend or copy them:

- `replay/history.ts`, `history-scan.ts`, `changelog-ports.ts` and `testing/memory-changelog.ts` are a second copy of
  what `@spinajs/replay` does, and only tests use it. History comes from `@spinajs/replay`; a test uses
  `MemoryChangeReader` of `@spinajs/replay/testing`.
- The tokens `HistoryContributors`, `AttributeHistoryContributors` and `StoredPolicySplicers` in
  `replay/contributor.ts`: nothing registers under them. The interfaces beside them are in use.
- `UNSAFE` in `eval/caveats.ts`: use `UNSAFE_KEYS` of `@spinajs/util`.

## Stays as it is

- The check by hand in `parse.ts`: a schema would make `ajv` a dependency of every app that reads a policy.
- The own SHA-256 in `canonical.ts`: it feeds stored hashes.
