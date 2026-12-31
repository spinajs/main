# Test a replayer without a database

A replayer is only trusted once you have seen it answer `faithful`, `divergent` and `unreplayable` for the right reasons. `MemoryChangeReader` from `@spinajs/replay/testing` holds a history stream in memory, so a mocha test can write a timeline of changes, record a decision, and run it through the real `ReplayService`.

## When to use

- You wrote a `Replayer` and want each verdict covered by a test.
- You want to check the gap reasons your replayer passes on: a change near the decision, missing coverage, a write outside the history.
- You write your own `StateSource` and need a stream to test it against.

## What you need

- Packages: `@spinajs/replay`, `@spinajs/testing` (dev), `mocha` and `chai` (dev)
- No database: the history, the current rows and the recordings live in memory.

## Steps

1. Build a small `StateSource` over a `MemoryChangeReader`: load a `ReplayHistory` for the instant, then answer each key with `stateAt` from the current row, its changes after the instant, its last change before it, and the coverage.
2. Keep the recordings in a `Map` behind a `RecordingSource`.
3. Register the fakes and the replayer under test with `useTestApp`. The real `DomainReplayService` resolves them.
4. In each test, append a timeline of changes, record one decision, replay it and assert on the report.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { RecordingSource, ReplayHistory, ReplayService, Replayer, StateSource, stateAt } from '@spinajs/replay';
import type { KeyState, Recording, ReplayBudget, ReplayOutcome, ReplayReport, ReplayWindow, RowImage, StateView } from '@spinajs/replay';
import { MemoryChangeReader } from '@spinajs/replay/testing';
import { useTestApp } from '@spinajs/testing';

// The replayer under test.
class DiscountReplayer extends Replayer {
  readonly domain = 'discount';

  async replay(recording: Recording, view: StateView, signal: AbortSignal): Promise<ReplayOutcome> {
    const { salesmanId, percent } = recording.payload as { salesmanId: string; percent: number };
    const limit = (await view.keys('discount_limit', [salesmanId])).get(salesmanId);
    signal.throwIfAborted();
    if (limit === undefined || !limit.known) {
      return { outcome: 'unknown', missing: [{ input: 'discount_limit', key: salesmanId, reason: limit?.known === false ? limit.reason : 'not read' }], divergences: [] };
    }
    return { outcome: percent <= Number(limit.value?.MaxPercent ?? 0), missing: [], divergences: [] };
  }
}

const ENTITY = 'discount_limit';
const decidedAt = new Date('2026-11-17T12:00:00.000Z');
let reader = new MemoryChangeReader();
const currentRows = new Map<string, RowImage>();
const recordings = new Map<string, Recording>();

class MemoryRecordings extends RecordingSource {
  readonly domain = 'discount';

  async load(id: string): Promise<Recording | undefined> {
    return recordings.get(id);
  }
}

class MemoryState extends StateSource {
  view(at: Date, window: ReplayWindow, budget: ReplayBudget, signal: AbortSignal): StateView {
    let loaded: Promise<ReplayHistory> | undefined;
    const keys = async (entity: string, ids: readonly string[]): Promise<ReadonlyMap<string, KeyState>> => {
      const history = await (loaded ??= ReplayHistory.load(reader, at, [ENTITY], { ...budget, window }, signal));
      const befores = await history.beforeOf(entity, ids);
      const since = await history.since(entity);
      return new Map(ids.map((id): [string, KeyState] => [id, stateAt(at, { entity, current: currentRows.get(id), after: history.afterFor(entity, id), before: befores.get(id), since, window })]));
    };
    return { at, keys, select: () => Promise.resolve({ rows: [], gaps: [{ input: ENTITY, reason: 'this state source answers keys only' }] }) };
  }
}

function recordDecision(id: string, percent: number, allowed: boolean): void {
  recordings.set(id, { id, domain: 'discount', at: decidedAt, now: decidedAt, durationMs: 40, outcome: allowed, versions: {}, payload: { salesmanId: '42', percent } });
}

function raiseLimitTo(maxPercent: number, at: Date): void {
  const before = currentRows.get('42');
  reader.append([{ entity: ENTITY, op: 'put', key: '42', image: { MaxPercent: maxPercent }, before, at }]);
  currentRows.set('42', { MaxPercent: maxPercent });
}

describe('DiscountReplayer', () => {
  const app = useTestApp({
    register: (container) => {
      container.register(MemoryRecordings).as(RecordingSource);
      container.register(DiscountReplayer).as(Replayer);
      container.register(MemoryState).as(StateSource);
    },
  });

  const replay = async (id: string): Promise<ReplayReport | undefined> => (await app().resolve(ReplayService)).replay('discount', id);

  beforeEach(() => {
    recordings.clear();
    currentRows.clear();
    // Salesman 42 has had a limit of 10 percent since 10 November; history covers the whole month.
    reader = new MemoryChangeReader().cover(ENTITY, new Date('2026-11-01T00:00:00.000Z'));
    reader.append([{ entity: ENTITY, op: 'add', key: '42', image: { MaxPercent: 10 }, at: new Date('2026-11-10T09:00:00.000Z') }]);
    currentRows.set('42', { MaxPercent: 10 });
  });

  it('judges a refusal by the limit of its moment, not by today', async () => {
    recordDecision('d1', 20, false);
    raiseLimitTo(25, new Date('2026-11-18T09:00:00.000Z'));
    expect(await replay('d1')).to.deep.include({ replay: 'faithful', evidence: 'outcome' });
  });

  it('flags an approval above the limit of its moment', async () => {
    recordDecision('d2', 20, true);
    expect(await replay('d2')).to.deep.include({ replay: 'divergent', divergences: [{ part: 'outcome', recorded: 'true', replayed: 'false' }] });
  });

  it('cannot tell when the limit changed within the window of the decision', async () => {
    recordDecision('d3', 20, false);
    raiseLimitTo(25, new Date(decidedAt.getTime() + 500));
    const report = await replay('d3');
    expect(report?.replay).to.equal('unreplayable');
    expect(report?.missing[0]).to.include({ input: 'discount_limit', key: '42' });
    expect(report?.missing[0].reason).to.match(/within the ambiguity window of the decision/);
  });

  it('cannot tell when the limit was changed outside the history', async () => {
    recordDecision('d4', 20, false);
    currentRows.set('42', { MaxPercent: 30 });
    expect((await replay('d4'))?.missing[0].reason).to.match(/a write outside the changelog/);
  });

  it('answers nothing for an unknown id', async () => {
    expect(await replay('nope')).to.equal(undefined);
  });
});
```

## How it works

- `MemoryChangeReader` implements `ChangeReader`: `append` numbers each entity's changes from 1 (`seq`), `cover(entity, since)` sets the coverage `coveredSince` answers. Images go through JSON, as in a trail table.
- `ReplayHistory.load` scans the changes from `window.beforeMs` before the instant on, within the budget the service gives. `afterFor`, `beforeOf` and `since` give `stateAt` its inputs.
- `stateAt` undoes the changes after the instant, or returns a gap when a change lies inside the window, the stream is not covered, or the current row does not match the last change.
- `useTestApp` registers the fakes before anything resolves and puts the container back after each test ([Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md)).

The read order a real store needs, with `catchUp()` and `headOf`, is in [History scan](../02-history-scan.md#the-state-of-keys-at-an-instant-read-in-the-safe-order).

## Variations

- **A transaction that commits late.** `reader.appendPending([...])` takes the `seq` numbers now and shows the changes only after `reader.commit(pending)`. Use it to test what your `StateSource` does with a change that appears between two reads.
- **Write in the middle of a replay.** Set `reader.beforeRead = (read) => { ... }`; it runs before every `afterInstant`, `latest` and `coveredSince`, so a test can append a change exactly between two reads.
- **Retention.** `reader.prune(cutoff)` drops the changes at or before `cutoff` and moves the coverage up to it; a decision older than the cutoff then replays as a gap `the discount_limit history starts at <instant>`.
- **Small pages.** `new MemoryChangeReader(2)` returns at most two changes per `afterInstant`, to cover paging.
- **Test limits.** Pass `config: { replay: { domains: { discount: { maxChanges: 1 } } } }` to `useTestApp`: a timeline with two changes after the decision then replays as `unreplayable` with `input: 'history-budget'`, `key: 'maxChanges'`.
- **Test the verdict rules alone.** `verdictOf(recorded, outcome)` is a pure function: call it with a hand-written `ReplayOutcome` to check how the service will judge it.

## Pitfalls

- **Shared state between tests.** The reader, rows and recordings above are module variables: reset them in `beforeEach`.
- **A recording in the future.** A recording whose instant is more than `replay.clockSkewMs` ahead of the test's clock is `unreplayable` (`input: 'record'`). Use fixed past dates.
- **Two state sources.** The `StateSource` registered last is used. A test process that imports `@spinajs/replay-orm` at the top of a file has `HistoryStateSource` registered already, and the fake registered in `register` takes its place. When the package is first imported inside a test, after the fake was registered, `HistoryStateSource` is the last one and is used.

## See also

- [History scan](../02-history-scan.md#testing-memorychangereader): every member of `MemoryChangeReader`
- [State at an instant](../01-state-at-an-instant.md): the gap reasons
- [Make a decision replayable from the ORM history](01-make-a-decision-replayable.md): the same replayer on real models
