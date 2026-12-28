# `@spinajs/replay`

The domain-free core of replay: would a logged computation answer the same if it ran again at the instant it was made. It rebuilds the state of keyed records at that instant from their rows now and a history stream, names every input it cannot prove, and turns a domain's answer into a verdict: `faithful`, `divergent` or `unreplayable`.

The package reads no database and knows no domain. It ships no `StateSource`, `RecordingSource` or `Replayer`: an application or an integration package registers them; `@spinajs/replay-orm` registers a `StateSource` over the row history of tracked models. It does **not** record anything; the history comes from a stream such as [`@spinajs/orm-history`](../orm-history/README.md), the recordings from a store the domain writes.

## Install

```sh
npm install @spinajs/replay
```

## Features

| Feature | What it does |
| --- | --- |
| [State at an instant](01-state-at-an-instant.md) | `stateAt`, `coverageGap` and `sameImage`: the state of one key at an instant, or a gap that names why it cannot be told. |
| [History scan](02-history-scan.md) | `ChangeReader` and `ReplayHistory`: a bounded, paged read of a history stream around a recording's instant; `MemoryChangeReader` for tests. |
| [Replay service](03-replay-service.md) | `ReplayService` and `DomainReplayService`: loads a recording, hands the domain's replayer the state at its instant, applies the verdict rules, the limits under `replay.*`. |
| [A replayable domain](04-replayable-domain.md) | The four parts an application writes to make its own computation replayable, with a complete example. |

Task-first guides: [Recipes](recipes/README.md).

## Quick start

The state of one role assignment at the instant of a decision, from its row now and its changes after that instant:

```ts sample
import { stateAt } from '@spinajs/replay';
import type { ReplayChange } from '@spinajs/replay';

const decidedAt = new Date('2026-11-17T12:00:00.000Z');

// The assignment was removed one minute after the decision.
const removed: ReplayChange = {
  entity: 'authz_assignment',
  key: 'user:7',
  op: 'remove',
  image: { role: 'editor' },
  before: { role: 'editor' },
  at: new Date('2026-11-17T12:01:00.000Z'),
  seq: 42,
  traceId: null,
};

export const assignment = stateAt(decidedAt, {
  entity: 'authz_assignment',
  current: undefined,
  after: [removed],
  since: new Date('2026-11-01T00:00:00.000Z'),
  window: { beforeMs: 6_000, afterMs: 1_000 },
});
// { known: true, value: { role: 'editor' }, origin: 'history', seq: 42 }
```

## Related packages

- [`@spinajs/orm-history`](../orm-history/README.md): the row history of ORM models, a stream a `ChangeReader` can read; its [coverage](../orm-history/05-coverage.md) answers `coveredSince`.
- [`@spinajs/audit`](../audit/README.md): the trails that hold the history and, for some domains, the recordings.
- [`@spinajs/authz-orm`](../authz-orm/10-decision-replay.md): the replay of authz decisions; [`@spinajs/authz-replay`](../authz-replay/README.md) runs it on this package.
