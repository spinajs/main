# Replay service

`ReplayService.replay(domain, id)` replays one logged computation and answers a `ReplayReport`: `faithful`, `divergent` or `unreplayable`, with every input it could not establish and every part it proved different. `DomainReplayService` is the registered implementation; it runs any domain whose parts are registered, under the limits of `replay.*`.

## How it works

1. `DomainReplayService.replay(domain, id, options)` refuses an aborted `signal` and a `maxChanges` that is not a positive integer (`InvalidOperation`).
2. It resolves every `RecordingSource` and `Replayer`, and the `StateSource`, from the container the service was built in. The domain must have exactly one source and one replayer, and a state source must be registered; otherwise `InvalidOperation`.
3. `replayLimits(domain)` reads the limits. When `concurrency` replays of the domain already run in this process, it throws `ReplayBusy`.
4. The domain's `RecordingSource.load(id)` returns the recording, or `undefined`, which the service returns as is. `RecordingUnreadable` becomes an `unreplayable` report; any other error rejects.
5. A recording of another domain, without a valid instant, or whose instant is later than this process's clock plus `clockSkewMs`, becomes `unreplayable` with `input: 'record'`.
6. `replayWindow(recording, limits)` gives the window. The service builds a signal that aborts on the caller's signal, on `timeoutMs`, and when the replay ends, and a budget of `maxChanges` and `maxKeys`.
7. `StateSource.view(at, window, budget, signal)` gives the state at the recording's instant; the domain's `Replayer.replay(recording, view, signal, budget)` evaluates against it.
8. `verdictOf(recording.outcome, outcome)` turns the replayer's answer into the verdict; the report carries the replayer's `tree` when it has one.

```mermaid
sequenceDiagram
  participant C as caller
  participant S as DomainReplayService
  participant R as RecordingSource
  participant V as StateSource
  participant P as Replayer
  C->>S: replay(domain, id)
  S->>R: load(id)
  R-->>S: Recording
  S->>V: view(at, window, budget, signal)
  V-->>S: StateView
  S->>P: replay(recording, view, signal, budget)
  P->>V: view.keys / view.select
  P-->>S: ReplayOutcome
  S->>S: verdictOf(recorded outcome, outcome)
  S-->>C: ReplayReport
```

## The contracts

### `Recording`

A logged computation, as its domain's `RecordingSource` returns it.

| Member | Meaning |
| --- | --- |
| `id` | The recording's id in its domain. |
| `domain` | `authz`, `pricing`, and so on; must equal the domain asked for. |
| `at` | The instant the state is rebuilt at. |
| `now` | The instant the computation saw as "now", for the replayer; the service does not read it. |
| `durationMs` | How long the computation read state; widens the window backwards. |
| `outcome` | What the computation answered, compared with the replayed outcome. |
| `versions` | Artifact kind to the hash of the version the computation ran on, for the replayer and its `ArtifactSource`s. |
| `inputsHash` | Optional hash of the inputs, for a replayer that recomputes it. |
| `payload` | Domain data, opaque to the service. |

### `ReplayOutcome`

What a replayer answers.

| Member | Meaning |
| --- | --- |
| `outcome` | The replayed answer, or the string `'unknown'` when it cannot determine one. |
| `missing` | `ReplayMissing[]`: `{ input, reason, key? }` for every input it could not establish. |
| `divergences` | `ReplayDivergence[]`: `{ part, recorded, replayed, key? }` for every part it proved different. |
| `evidence` | `'inputs-hash'` when the replayer recomputed the inputs hash, else `'outcome'`. |
| `tree` | Optional explanation, copied to the report. |

An `outcome` other than `'unknown'` asserts that no input listed in `missing` could change it. A replayer that cannot assert that answers `'unknown'`.

### `ReplayReport`

`{ id, domain, replay, evidence?, missing, divergences, tree? }`, with `replay` one of `ReplayVerdict`: `'faithful' | 'divergent' | 'unreplayable'`.

### Verdict rules: `verdictOf(recorded, outcome)`

Applied in order; the first that matches decides.

| # | Condition | Verdict |
| --- | --- | --- |
| 1 | A `missing` input whose name starts with `artifact:` | `unreplayable`, with every missing input |
| 2 | A divergence with `part: 'artifact-hash'` | `divergent`, with those divergences only |
| 3 | `outcome` is `'unknown'` | `unreplayable`, with every missing input; `{ input: 'evaluation' }` when the list is empty |
| 4 | `outcome` differs from the recorded one by [`sameImage`](01-state-at-an-instant.md#sameimagea-b-precisionms--1) | `divergent`, `part: 'outcome'` with both as text |
| 5 | Any other divergence the replayer reports | `divergent` |
| 6 | Otherwise | `faithful`, `evidence` from the replayer or `'outcome'`, `missing` dropped |

### Inputs the service names

| `input` | Verdict | When |
| --- | --- | --- |
| `record` | `unreplayable` | `RecordingUnreadable`, another domain, an invalid instant, a window before the earliest `Date`, an instant past this process's clock plus `clockSkewMs`. |
| `history-budget` | `unreplayable` | A read of the view, or the replayer, threw `ReplayBudgetExceeded`; `key` names the limit. |
| `timeout` | `unreplayable` | The replay ran past `timeoutMs`. |
| `state` | `unreplayable` | The replayer answered while a read of the view was still running. |
| `evaluation` | `unreplayable` | The replayer answered `'unknown'` with nothing in `missing`. |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `replay.maxChanges` | integer | `50000` | 1 to 500,000 | Changes one replay may read. |
| `replay.maxKeys` | integer | `5000` | 1 to `Number.MAX_SAFE_INTEGER` | Keys one replay may resolve. |
| `replay.maxDepth` | integer | `8` | 1 to `Number.MAX_SAFE_INTEGER` | Depth bound for a replayer's evaluator; the service does not apply it. |
| `replay.maxCalls` | integer | `10000` | 1 to `Number.MAX_SAFE_INTEGER` | Call bound for a replayer's evaluator; the service does not apply it. |
| `replay.timeoutMs` | integer | `15000` | 1 to 2,147,483,647 | Wall clock of one replay. |
| `replay.concurrency` | integer | `2` | 1 to `Number.MAX_SAFE_INTEGER` | Replays of one domain at once in a process. |
| `replay.clockSkewMs` | integer | `1000` | 1 to 2,147,483,647 | Clock difference between nodes; both sides of the window. |
| `replay.commitLagMs` | integer | `5000` | 1 to 2,147,483,647 | Time a change may take from its instant to its commit; the backward side of the window. |
| `replay.domains.<domain>.<key>` | integer | the key under `replay.*` | as above | The same eight keys for one domain. A domain name starts with a letter, then up to 63 letters, digits, `_` or `-`. |

```ts
export default {
  replay: {
    timeoutMs: 20_000,
    domains: {
      pricing: { maxChanges: 100_000, concurrency: 4 },
    },
  },
};
```

- An unknown key, or a value out of its bounds, fails the boot. Where the configuration resolved before this package was imported, the schema checks the section at the import, and `replayLimits(domain)` throws `InvalidConfiguration` while it is refused.
- `replayLimits(domain?)` returns `replay.domains.<domain>.*` over `replay.*`, which the schema fills with the defaults, and throws `InvalidOperation` before the configuration is resolved; a replayer reads `maxDepth` and `maxCalls` from it.
- `replayWindow(recording, limits)` returns `{ beforeMs: durationMs + clockSkewMs + commitLagMs, afterMs: clockSkewMs }`. With the defaults and a recording of 40 ms: `{ beforeMs: 6040, afterMs: 1000 }`.
- `options.maxChanges` of one call replaces the domain's `maxChanges`, capped at `REPLAY_MAX_CHANGES_LIMIT` (500,000).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ReplayService` | `ReplayService`, singleton, registered when the package is imported | `DomainReplayService` | none | `DI.register(MyService).as(ReplayService)`. |
| `RecordingSource` | `RecordingSource`, resolved as a list (`Array.ofType`) | none | none | `@Injectable(RecordingSource)` on a subclass with its `domain`; one per domain. |
| `Replayer` | `Replayer`, resolved as a list | none | none | `@Injectable(Replayer)` on a subclass with its `domain`; one per domain. |
| `StateSource` | `StateSource`, the registration made last | none | `HistoryStateSource` of [`@spinajs/replay-orm`](../replay-orm/README.md) | `@Injectable(StateSource)` on a subclass; to replace the one of `@spinajs/replay-orm`, import that package first (see below). |
| `ArtifactSource` | not resolved by the service | none | none | Subclass it with a `kind` and `load(hash)`; a replayer resolves the ones it needs. |

The parts are resolved on every call to `replay`, so they can be registered any time before the first replay.

Of several state sources the one registered last answers. `@spinajs/replay-orm` registers its own when it is first imported, and `@spinajs/authz-replay` imports that package. Import both before the module of your source; imported later, they put `HistoryStateSource` in the place of yours without an error:

```ts
import '@spinajs/replay-orm';
import './tracked-models-state.js'; // @Injectable(StateSource) class TrackedModelsState
```

The parts and the service belong to one container. In a child container made with `isolateSingletons: true` (a test app with `scope: 'child'`) the service finds the parts of the child. In a plain `DI.child()` it is the shared singleton of the root, as every singleton is, and finds the parts of the root only. `HistoryStateSource` reads the ORM of the root container, also when it is used in an isolated child.

[A replayable domain](04-replayable-domain.md) has a complete example of every part.

### `StateView`

What `StateSource.view` returns; every answer may contain gaps.

| Member | Returns |
| --- | --- |
| `at` | The recording's instant. |
| `keys(entity, ids)` | A map of each id to its [`KeyState`](01-state-at-an-instant.md#result-keystate). |
| `select(entity, where)` | `{ rows, gaps }`: the rows whose columns matched `where` at `at`, current matches plus rows that matched before a later change, and the gaps that stop it answering in full. |

### Errors

| Error | Thrown when |
| --- | --- |
| `ReplayBusy` | `concurrency` replays of the domain run in this process; carries `domain` and `concurrency`. |
| `RecordingUnreadable` | Thrown by a `RecordingSource` for a stored recording it cannot read back; the service answers `unreplayable`. |
| `InvalidOperation` | A missing part, a recording source or a replayer registered twice for one domain, no resolved `Configuration`, an invalid `maxChanges`. |
| `InvalidConfiguration` | The schema refused the `replay` section. |

## Important behaviour

- The timeout and the caller's abort end the call at once. The replayer's work goes on in the background against a view that rejects every read and a signal that is aborted; a synchronous loop cannot be stopped in-process.
- A caller's abort rejects the call with the signal's reason. An abort while the recording loads is seen when the load returns.
- The domain's concurrency slot stays taken until the replayer's promise settles. A replayer that never settles holds its slot forever.
- A read of the view that fails with anything but a budget or the timeout rejects the replay, also when the replayer caught the failure and answered anyway.
- The service watches the view only. Reads a replayer makes through its own `ReplayHistory` are not watched: their failures must escape, or the replayer answers `'unknown'`.
- Outcomes compare as JSON values: an outcome holding a `bigint`, a `Map` or a `Set` is never the same and replays `divergent`.
- A recorder whose clock ran a few seconds ahead, replayed hours later, cannot be told apart from a correct one.

## Best practices

- Return `undefined` from `load` for an id the domain does not hold; throw `RecordingUnreadable` only for a stored recording that cannot be read.
- Honour `signal` in every await of a replayer, and await or catch every read of the view.
- Keep `outcome` a plain JSON value, so the recorded and the replayed one compare by value.
- Name the artifact in `missing` as `artifact:<kind>` when an `ArtifactSource` has nothing under a hash, and report a hash mismatch as `part: 'artifact-hash'`.

## Patterns and antipatterns

```ts
// Don't: a determined outcome while an input is missing claims more than the replay knows
return { outcome: allowed, missing: [{ input: 'discount_limit', key: id, reason }], divergences: [] };

// Do: answer unknown and name the input
return { outcome: 'unknown', missing: [{ input: 'discount_limit', key: id, reason }], divergences: [] };
```

```ts
// Don't: a floating read rejects unhandled once the replay has ended
void view.keys('discount_limit', [id]);

// Do: await every read of the view
const limits = await view.keys('discount_limit', [id]);
```

## Examples

### Replay a quote and act on the verdict

```ts sample
import { DI } from '@spinajs/di';
import { ReplayBusy, ReplayService } from '@spinajs/replay';

export async function auditQuote(id: string): Promise<string> {
  const service = await DI.resolve(ReplayService);
  try {
    const report = await service.replay('pricing', id, { signal: AbortSignal.timeout(30_000) });
    if (report === undefined) return `no quote ${id}`;
    switch (report.replay) {
      case 'faithful':
        return `quote ${id} replays the same (${report.evidence ?? 'outcome'})`;
      case 'divergent':
        return `quote ${id} differs: ${report.divergences.map((d) => `${d.part} ${d.recorded} -> ${d.replayed}`).join('; ')}`;
      case 'unreplayable':
        return `quote ${id} cannot be replayed: ${report.missing.map((m) => `${m.input}: ${m.reason}`).join('; ')}`;
    }
  } catch (e) {
    if (e instanceof ReplayBusy) return 'too many replays running, try again';
    throw e;
  }
}
```

## Related

- [A replayable domain](04-replayable-domain.md): every part of a domain, registered and used.
- [History scan](02-history-scan.md): what a `StateSource` reads the history with.
- [Decision replay](../authz-orm/10-decision-replay.md) of `@spinajs/authz-orm`: the authz replay, with its own route and command.
