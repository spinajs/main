# `@spinajs/replay-orm`

Gives `@spinajs/replay` the past state of ORM models. It reads the row history that `@spinajs/orm-history` keeps, and rebuilds a row, or a set of rows, as it was at the instant of a decision. It also ships the command `spinajs replay`.

## Install

```sh
npm install @spinajs/replay @spinajs/replay-orm
```

Run `npx spinajs migrate-up` before the first start: the history of a model needs its [trail table and coverage table](../orm-history/01-tracking-models.md#who-migrates-the-trail-table).

## Features

| Feature | What it does |
| --- | --- |
| [Replayable models](#replayable-models) | `registerReplayState()` tracks a model and lets a replay read its past |
| [Reading the past](#reading-the-past) | `keys()` and `select()` answer rows as they were, and name what is unknown |
| [`spinajs replay`](#spinajs-replay) | Replays one recording from a terminal or CI and prints the verdict |

## Quick start

Track the limit a decision reads, and read it as it was when a replay asks:

```ts sample
import { Injectable } from '@spinajs/di';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import { Replayer } from '@spinajs/replay';
import type { Recording, ReplayOutcome, StateView } from '@spinajs/replay';
import { registerReplayState } from '@spinajs/replay-orm';

@Model('discount_limit')
export class DiscountLimit extends ModelBase<DiscountLimit> {
  @Primary()
  public Id: string;

  public Region: string;
  public MaxPercent: number;
}

registerReplayState(DiscountLimit, { columns: ['Region', 'MaxPercent'] });

@Injectable(Replayer)
export class RegionLimitReplayer extends Replayer {
  readonly domain = 'region-limit';

  async replay(recording: Recording, view: StateView): Promise<ReplayOutcome> {
    const { rows, gaps } = await view.select('discount_limit', { Region: recording.payload });
    if (gaps.length > 0) return { outcome: 'unknown', missing: [...gaps], divergences: [] };
    return { outcome: Math.max(0, ...rows.map((row) => Number(row.MaxPercent))), missing: [], divergences: [] };
  }
}
```

A domain also needs a `RecordingSource` that loads its past decisions. The recipe [Make a decision replayable from the ORM history](../replay/recipes/01-make-a-decision-replayable.md) builds both.

## Not in this package

- The verdict, the limits and the `replay.*` configuration: [Replay service](../replay/03-replay-service.md).
- Recording the changes of a model: [`@spinajs/orm-history`](../orm-history/README.md).
- Replaying authorization decisions: [`@spinajs/authz-replay`](../authz-replay/README.md), which uses this package.

## Replayable models

| Function | Use it when |
| --- | --- |
| `registerReplayState(Model, options)` | Nothing tracks the model yet; the options are those of [`registerHistory`](../orm-history/01-tracking-models.md) |
| `declareReplayState(Model, { entity?, trail? })` | The model is tracked already, by `@History()` or `audit.data.rules` |

`entity` is the table of the model and `trail` is `history` unless set. Both must be the ones the model is tracked under. One entity has one model: a second model for the same entity throws `InvalidOperation`.

Register the model before the decisions you want to replay. The history starts at the [first boot that tracks the model](../orm-history/05-coverage.md), and an older decision is `unreplayable`.

## Reading the past

Importing the package registers `HistoryStateSource`, the `StateSource` of the process. To use your own source instead, [import it after this package](../replay/03-replay-service.md#services-and-extension-points). A replayer reads through the view it gets:

| Method | Answers |
| --- | --- |
| `view.keys(entity, ids)` | For each id its state at the instant, or `known: false` with the reason |
| `view.select(entity, where)` | The `rows` whose columns matched `where` at the instant, and the `gaps` |

A row is a gap when:

- the row was written past the model, by raw SQL, and its state does not fit its last recorded change;
- it changed too close to the instant, see [the window](../replay/03-replay-service.md#how-it-works);
- its history was erased with `forget`;
- its trail does not use `TableAuditStore`, or it masks, hashes or omits the payload.

Raw SQL on a row with no recorded change goes unnoticed: the replay takes the row as it is now, and misses a deleted one.

The view adds no tenant filter. A replayer of a `@Tenant` model puts the tenant column into every `select`, and checks it on every row that `keys` answers.

> [!WARNING]
> A transaction that writes a tracked model and stays open longer than `replay.commitLagMs` can be counted on the wrong side of a decision. Set the key above your longest writing transaction.

A read inside an open transaction throws `ReplayReadInTransaction`.

## `spinajs replay`

```
spinajs replay <domain> <id> [-f text|json] [--max-changes <n>] [--fail-on divergent|unreplayable|never]
```

| Option | Meaning |
| --- | --- |
| `-f, --format` | `text` (default) or `json` |
| `--max-changes <n>` | How many history changes the replay may read |
| `--fail-on` | Exit code 1 at this verdict or a worse one; default `divergent` |

The order of the verdicts is `faithful`, `divergent`, `unreplayable`, so the default fails on the last two. An unknown id, or any error, exits with 1 too, also with `never`. The command prints the whole report and checks no permission.

A CLI process loads command files, not the modules of your application. Give a domain its own command that extends `ReplayCliCommand` of `@spinajs/replay-orm/cli` and imports the domain: see [Replay a batch of recordings](../replay/recipes/02-replay-a-batch-by-verdict.md#variations).

## Related packages

- [`@spinajs/replay`](../replay/README.md): the replay service and its contracts.
- [`@spinajs/orm-history`](../orm-history/README.md): the row history this package reads.
- [`@spinajs/audit-orm`](../audit-orm/README.md): the table that holds the history.
