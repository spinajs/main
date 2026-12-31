# @spinajs/replay

For editing this package. How to use it: [docs/replay](../../docs/replay/README.md).

The verdict is evidence in an audit. A state guessed where history cannot prove it, or a read in the wrong order,
reports a changed decision as `faithful`, and nothing shows the mistake.

## Test

From this folder. `--no-config` is needed: `.mocharc.json` lists every test file beside the one you name.

```sh
npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail
```

No test needs a service. `MemoryChangeReader` (`src/testing.ts`, public) writes late commits and changes between reads.

## Invariants

- **What cannot be proven is a gap, never a guess.** `NaN` limits are refused because no count is above `NaN`; values
  JSON cannot hold and values deeper than 256 levels compare as different.
- **Read order: scan, current rows, `catchUp`, `headOf`, `beforeOf`, `since` last.** Each read may only see a later
  state than the one before it; coverage read first could vouch for rows a prune then deleted.
- **A pass that runs or failed makes every read of `ReplayHistory` throw**, and a change read new on a later page is
  held back until the next pass: the page before it may have passed over an earlier change of the key.
- **Of the errors in a replay, only a budget stop and the timeout's own reason become `unreplayable`.** Any other
  failed read rejects the replay, also when the replayer swallowed it: a fault must not pass for a gap.
- **A domain's slot is freed when the replayer's promise settles, not when the call ends.** The abandoned work still
  reads the database, and `concurrency` bounds the work.
- **Schema: no defaults under `domains`**, they would hide `replay.*`, and a maximum on every key, because an integer
  type lets `Infinity` through. It stays a literal of top-level constants, or the compiler records no `replay.*` key;
  look for `CMP001` in the fragment (`node scripts/build-fragments.mjs --only replay`, from the root).
- **The comparison of JSON text stays linear.** It runs on stored text of any length.
- **No database and no domain in here**: `replay-orm` and `authz-replay` add them.

## Where a change reaches further

- The rules of `verdictOf`: `packages/authz-replay/src/outcome.ts` maps a report onto them and throws when the two
  verdicts differ; the table in `docs/replay/03-replay-service.md` lists them.
- `ChangeReader`, `StateView`, `ReplayHistory`: `packages/replay-orm`, `packages/authz-replay`, and the samples in
  `docs/replay/02-history-scan.md` and `04-replayable-domain.md`.
- `sameImage`: the rule for numbers a double merges is the one of `sameJsonText` in `packages/orm-history`. Change both.
- An export of the index: the list in `test/exports.test.ts`.

## Old patterns

They break the rules of `using-di` and `using-configuration`. Do not copy or extend them: the loose functions around
`DomainReplayService` in `service.ts`, `replayLimits()` in `config.ts`.
