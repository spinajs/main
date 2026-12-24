# Replay a batch of recordings and sort them by verdict

After a bug fix or an incident, you want to know which past decisions were wrong. Replay each one with `ReplayService`, wait when the domain is busy, stop the batch on demand, and sort the reports into `faithful`, `divergent` and `unreplayable`. Tune the limits per domain, and run single replays from the terminal.

## When to use

- A nightly job samples yesterday's decisions and alerts on any `divergent` one.
- An incident review replays every decision of an hour and lists which inputs could not be proven.
- A support engineer checks one decision from a terminal or a CI step.

## What you need

- Packages: `@spinajs/replay`, `@spinajs/di`
- A replayable domain: a `RecordingSource` and a `Replayer` for it, and one `StateSource` in the process ([Make a decision replayable from the ORM history](01-make-a-decision-replayable.md)).
- For the terminal: `@spinajs/replay-orm` installed, which ships the `spinajs replay` command.

## Steps

1. Resolve `ReplayService` and call `replay(domain, id, { signal })`. An `undefined` report means the domain's source has no recording with that id.
2. Catch `ReplayBusy`: `replay.concurrency` replays of the domain already run in this process. Wait and ask again.
3. Run at most `replayLimits(domain).concurrency` replays at once, and pass one `AbortSignal` to all of them so the batch can be stopped.
4. Act on `report.replay`: `divergences` say what differs, `missing` says which input could not be established and why.

```ts sample
import { setTimeout as sleep } from 'node:timers/promises';

import { DI } from '@spinajs/di';
import { ReplayBusy, ReplayService, replayLimits } from '@spinajs/replay';
import type { ReplayReport } from '@spinajs/replay';

export interface ReplaySummary {
  faithful: string[];
  divergent: ReplayReport[];
  unreplayable: ReplayReport[];
  notFound: string[];
}

async function replayWhenFree(service: ReplayService, domain: string, id: string, signal: AbortSignal): Promise<ReplayReport | undefined> {
  for (;;) {
    try {
      return await service.replay(domain, id, { signal });
    } catch (e) {
      if (!(e instanceof ReplayBusy)) throw e;
      await sleep(500, undefined, { signal });
    }
  }
}

export async function replayAll(domain: string, ids: readonly string[], signal: AbortSignal): Promise<ReplaySummary> {
  const service = await DI.resolve(ReplayService);
  const summary: ReplaySummary = { faithful: [], divergent: [], unreplayable: [], notFound: [] };
  const queue = [...ids];

  const worker = async (): Promise<void> => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      const report = await replayWhenFree(service, domain, id, signal);
      if (report === undefined) summary.notFound.push(id);
      else if (report.replay === 'faithful') summary.faithful.push(id);
      else summary[report.replay].push(report);
    }
  };

  await Promise.all(Array.from({ length: replayLimits(domain).concurrency }, worker));
  return summary;
}

export function describeReport(report: ReplayReport): string {
  switch (report.replay) {
    case 'faithful':
      return `${report.id}: same answer (${report.evidence ?? 'outcome'})`;
    case 'divergent':
      return `${report.id}: ${report.divergences.map((d) => `${d.part} was ${d.recorded}, replays as ${d.replayed}`).join('; ')}`;
    case 'unreplayable':
      return `${report.id}: ${report.missing.map((m) => `${m.input}${m.key === undefined ? '' : ` ${m.key}`}: ${m.reason}`).join('; ')}`;
  }
}

export async function nightlyCheck(ids: readonly string[]): Promise<string[]> {
  const summary = await replayAll('discount', ids, AbortSignal.timeout(10 * 60_000));
  return [...summary.divergent, ...summary.unreplayable].map(describeReport);
}
```

5. Set the limits of the domain in the configuration. Every key under `replay.*` can be set for one domain under `replay.domains.<domain>.*`:

```ts
// src/config/replay.ts
export default {
  replay: {
    commitLagMs: 10_000,
    domains: {
      discount: { timeoutMs: 30_000, concurrency: 4, maxChanges: 200_000 },
    },
  },
};
```

## How it works

- `DomainReplayService` counts the replays of each domain in the process. Past `concurrency` it throws `ReplayBusy`, which carries `domain` and `concurrency`.
- Each replay gets its own signal: it aborts on yours, on `timeoutMs`, and when the replay ends. Your abort rejects the call with the signal's reason; the timeout answers `unreplayable` with `input: 'timeout'`.
- A replay that reads more than `maxChanges` history changes or `maxKeys` keys is `unreplayable` with `input: 'history-budget'`, its `key` naming the limit.
- The window around the recording's instant is `durationMs + clockSkewMs + commitLagMs` back and `clockSkewMs` forward (`replayWindow(recording, limits)`). Any change inside it makes that key a gap, since it may be on either side of the instant.

All keys, defaults and bounds are in [Configuration](../03-replay-service.md#configuration).

## Variations

- **A bigger budget for one replay.** `service.replay('discount', id, { maxChanges: 400_000 })` replaces the domain's `maxChanges` for that call, capped at `REPLAY_MAX_CHANGES_LIMIT` (500,000).
- **From a terminal or CI.** `@spinajs/replay-orm` ships `spinajs replay <domain> <id>`. It prints the report, waits while the domain is busy, and exits 1 at `--fail-on` or a worse verdict (default `divergent`, so `unreplayable` fails too):

  ```sh
  npx spinajs replay discount 7d0f6c1e-1b52-4c55-9a8e-3a1f0b1c2d3e --format json --fail-on unreplayable
  ```

- **A command for your own domain.** `spinajs replay` sees only the domains its process imports: list the module that declares your `RecordingSource` and `Replayer` in [`system.cli.imports`](../../cli/01-running-the-cli.md#configuration). For a command name or options of your own, write a command that imports that module; `ReplayCliCommand` of `@spinajs/replay-orm/cli` supplies the boot, the busy wait, the report and the exit code. Put the file in a folder listed in `system.dirs.cli` ([Write your first command](../../cli/recipes/01-first-command.md)):

  ```ts
  import { Argument, Command, Option } from '@spinajs/cli';
  import { REPLAY_FAIL_ON, REPLAY_FORMATS, ReplayCliCommand } from '@spinajs/replay-orm/cli';
  import type { ReplayCliOptions } from '@spinajs/replay-orm/cli';

  import '../replay/discount.js';

  @Command('discount:replay', 'Replays one discount approval at its instant')
  @Argument('id', true, 'the id of the approval')
  @Option({ flags: '-f, --format <format>', defaultValue: 'text', choices: [...REPLAY_FORMATS] })
  @Option({ flags: '--fail-on <verdict>', defaultValue: 'divergent', choices: [...REPLAY_FAIL_ON] })
  export class DiscountReplayCommand extends ReplayCliCommand {
    public async execute(id: string, options: ReplayCliOptions = {}): Promise<void> {
      await this.replayAndReport('discount', id, options);
    }
  }
  ```

## Pitfalls

- **`timeout` is not a verdict on the decision.** It says the replay ran out of time. Raise `replay.domains.<domain>.timeoutMs` and run it again.
- **A replayer that ignores its signal keeps its slot.** After the timeout or your abort the call returns at once, but the domain's concurrency slot stays taken until the replayer's promise settles. One that never settles blocks the domain for the life of the process.
- **Zero is not a setting.** `clockSkewMs` and `commitLagMs` are at least 1. Set `commitLagMs` above the longest transaction that writes a replayed table: with `@spinajs/replay-orm`, a transaction open longer than the window before the instant counts as done before it, with no gap.
- **An unknown key fails the boot.** The `replay` section accepts only its eight keys and `domains`, so a misspelt key is an error, not a silent default.
- **A recorder clock ahead of this process.** A recording whose instant is more than `clockSkewMs` ahead of this process's clock is `unreplayable` (`input: 'record'`).

## See also

- [Replay service](../03-replay-service.md): the flow, the verdict rules, the inputs the service names
- [Make a decision replayable from the ORM history](01-make-a-decision-replayable.md)
- [Gate a CI pipeline on spinajs commands](../../cli/recipes/08-gate-ci.md)
