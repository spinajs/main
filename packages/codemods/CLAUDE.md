# @spinajs/codemods

For editing this package. Behaviour and API: [docs/codemods/README.md](../../docs/codemods/README.md).

It rewrites the 3.x source of a user's project to 4.x. A wrong rewrite edits code we never see, so a transform leaves
what it cannot prove and reports it.

## Test

From `packages/codemods`:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs. The transforms are in `test/transforms/fixtures.test.ts`.

## Invariants

- A transform is idempotent: `fixtures.test.ts` runs each one on its own output and expects `false` and equal text.
- `apply()` returns `true` only when it changed the file: `runTransforms()` saves exactly those files.
- Code found and not rewritten goes to `report(node, message)`; the CLI prints only that. A `TODO(spinajs-4)` comment
  alone does not show in the run.
- Write comments with `insertNotes()` (`src/transforms/notes.ts`): it keeps the line ending of the file and skips a
  note that is there.
- Resolve a variable by its symbol, as `conditionPolarity()` does, not by its text: other scopes reuse the name.
- A new transform goes into `V4_TRANSFORMS`; `fixtures.test.ts` checks the names in order and that every folder under
  `test/fixtures/` has a row in `CASES`.

## Where a change reaches further

- `packages/cli/src/cli/upgrade.ts` reads every member of `RunResult`.
- The note texts name docs pages and anchors in `docs/http/`, and `docs/codemods/04-removed-names.md`; they are in
  users' files, so keep those pages and anchors.
- `README.md` here and `docs/codemods/02-v4-transforms.md` describe each transform.
