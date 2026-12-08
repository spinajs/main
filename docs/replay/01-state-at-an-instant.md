# State at an instant

`stateAt(t, input)` answers what one keyed record held at instant `t`: its row now, with the changes after `t` undone. When the history cannot vouch for that answer it returns a gap with a reason instead of a guess. Use it wherever a past state must be proven, not assumed: replaying a decision, answering "what did this row hold when X happened".

## How it works

1. `coverageGap(t, entity, since, window)` checks that the stream holds every write of the entity from `t - window.beforeMs` on. Otherwise: a gap.
2. Every known change (`before` and `after`) whose `at` lies in `[t - window.beforeMs, t + window.afterMs]` makes a gap: it may be on either side of `t`.
3. The changes are walked in order. Each one must be able to follow the state the previous one left (the chain rule below). A break is a write the stream did not see: a gap.
4. The after-image of the last change must equal `current` by `sameImage`. Otherwise a write after it was not recorded: a gap.
5. No change after `t`: the state is `current`, `origin: 'current'`.
6. Otherwise the state is what the first change after `t` replaced, `origin: 'history'`, with that change's `seq`: nothing for an `add`, else its `before`, else the `image` of a `remove`. A change with neither takes the after-image of `before`; without `before`, or when that image is `null`, it is a gap.

## The change: `ReplayChange`

Every stream is read in one shape. `seq` orders the changes of one entity and is unique within it only; `at` may repeat.

| Field | Type | Meaning |
| --- | --- | --- |
| `entity` | `string` | The table or entity the key belongs to. |
| `key` | `string` | The record's key as text. |
| `op` | `'add' \| 'put' \| 'remove'` | `add` creates the key, `put` replaces what it held, `remove` deletes it. |
| `image` | `RowImage \| null` | The state after the change; for a `remove`, what was removed. `null` when the stream did not record it. |
| `before` | `RowImage \| null` | The state the change replaced, `null` when not recorded. |
| `at` | `Date` | When the stream recorded the change, by the clock of the process that wrote it. |
| `seq` | `number` | The change's position in its entity's stream. |
| `traceId` | `string \| null` | The request that made the change. |

`RowImage` is `Readonly<Record<string, unknown>>`: column name to JSON value. `ReplayChange<I>` takes another image type.

## Input: `KeyInput`

| Member | Required | Meaning |
| --- | --- | --- |
| `entity` | yes | Names the entity in a gap's reason. |
| `current` | yes | The key's row now, in the shape of the changes' images; `undefined` when the key is absent now. |
| `after` | yes | The key's changes with `at` after `t`, in `seq` order. |
| `before` | no | The key's last change with `at` at or before `t`, when the stream still holds it. |
| `since` | no | From when the stream holds every write of the entity. Read it after the key's changes. Absent: a gap. |
| `window` | yes | `{ beforeMs, afterMs }`, the ambiguity window around `t`. |
| `precisionMs` | no | Precision of the instants inside images, that of the coarsest column they come from. Default 1 ms. |

[`replayWindow(recording, limits)`](03-replay-service.md#configuration) computes the window the replay service uses.

## Result: `KeyState`

| Shape | Meaning |
| --- | --- |
| `{ known: true, value, origin: 'current' }` | Nothing changed after `t`: `value` is `current`. |
| `{ known: true, value, origin: 'history', seq }` | `value` is the state before change `seq`; `undefined` when the key did not exist. |
| `{ known: false, reason }` | The history cannot vouch for the state. |

### Gap reasons

| Reason | Cause |
| --- | --- |
| `the <entity> history starts at <instant>` | Coverage starts after `t - window.beforeMs`. |
| `the <entity> history starts nowhere (not covered)` | `since` is absent. |
| `change seq <n> at <instant> is within the ambiguity window of the decision` | A change lies inside the window around `t`. |
| `a write outside the changelog between seq <a> and seq <b>` | Change `b` cannot follow the state change `a` left. |
| `the current <entity> differs from its last logged change (seq <n>): a write outside the changelog` | `current` is not the after-image of the last change. |
| `seq <n> is a put without a before-image and no earlier change is retained` | The first change after `t` cannot say what it replaced. |

### The chain rule

A stream records no write that changes nothing, so each change must fit the state before it:

- `add` follows an absent key only.
- `put` and `remove` follow a present key only.
- A recorded `before` must equal that state. A `remove` without `before` but with an `image` must have an `image` equal to it.

## `sameImage(a, b, precisionMs = 1)`

The equality every check uses. It compares JSON values, so a `Date` and its ISO text are the same value.

- Instants (a `Date`, or ISO-8601 text with a zone) are equal when they differ by less than `precisionMs`.
- Two texts of a JSON object or array compare by value: key order and spacing do not count. A scalar text compares exactly.
- Object or array text holding a number a double cannot keep (more than 15 significant digits, out of range, subnormal) stays compared as text.
- Values JSON cannot hold (`Map`, `Set`, `bigint`, functions, symbols, non-finite numbers, invalid dates) and values nested deeper than 256 levels are never the same.

The text rule is wider than orm-history's, which compares by value only in a column it knows as JSON. A plain text column holding object or array text compares by value here too. That can hide only a write made outside the history, which changed nothing but the text.

## Important behaviour

- Every instant is another node's clock. The window absorbs clock skew and commit lag; set it from [the replay limits](03-replay-service.md#configuration), not to zero.
- An `image` of `null` never vouches for a state: a `put` without `before` right after such a change is a gap.
- `precisionMs` below the real precision of a column turns healthy keys into gaps; above it, hides changes smaller than it.
- `stateAt` is pure: it reads nothing. Reading `after`, `before`, `current` and `since` consistently is the caller's job ([History scan](02-history-scan.md)).

## Best practices

- Read `since` after the changes it vouches for: a retention run in between only moves it forward.
- Pass the precision of the coarsest date column an image holds: `precisionMs: 1000` for a column of seconds.
- Treat a gap as an answer, not an error: a replay that cannot prove its input reports it as `missing`.

## Patterns and antipatterns

```ts
// Don't: a key absent now with no change after T is not proof it was absent at T without coverage
const state = stateAt(t, { entity: 'offer', current: undefined, after: [], window });
// -> gap: the offer history starts nowhere (not covered)

// Do: pass the coverage of the entity, read after its changes
const state = stateAt(t, { entity: 'offer', current: undefined, after: [], since: await reader.coveredSince('offer'), window });
```

## Examples

### What a discount limit was when a quote was approved

```ts sample
import { coverageGap, stateAt } from '@spinajs/replay';
import type { ReplayChange, ReplayWindow } from '@spinajs/replay';

const window: ReplayWindow = { beforeMs: 6_000, afterMs: 1_000 };
const approvedAt = new Date('2026-11-17T12:00:00.000Z');
const trackedSince = new Date('2026-10-01T00:00:00.000Z');

// The limit of salesman 42 was raised from 10 to 25 percent the next day.
const raised: ReplayChange = {
  entity: 'discount_limit',
  key: '42',
  op: 'put',
  image: { Id: 42, MaxPercent: 25 },
  before: { Id: 42, MaxPercent: 10 },
  at: new Date('2026-11-18T09:00:00.000Z'),
  seq: 7,
  traceId: 'trace-7',
};

export function limitAtApproval(): number | string {
  const uncovered = coverageGap(approvedAt, 'discount_limit', trackedSince, window);
  if (uncovered !== undefined) return uncovered;

  const state = stateAt(approvedAt, { entity: 'discount_limit', current: { Id: 42, MaxPercent: 25 }, after: [raised], since: trackedSince, window });
  if (!state.known) return state.reason;
  return Number(state.value?.MaxPercent ?? 0);
}
// 10
```

### A write that bypassed the history

```ts sample
import { stateAt } from '@spinajs/replay';
import type { ReplayChange } from '@spinajs/replay';

const t = new Date('2026-11-17T12:00:00.000Z');

const created: ReplayChange = {
  entity: 'offer',
  key: 'o-1',
  op: 'add',
  image: { Price: 100 },
  before: null,
  at: new Date('2026-11-17T08:00:00.000Z'),
  seq: 1,
  traceId: null,
};

// The row now says 80, but the last recorded change left 100: a raw SQL update the stream never saw.
export const offer = stateAt(t, { entity: 'offer', current: { Price: 80 }, before: created, after: [], since: new Date('2026-11-01T00:00:00.000Z'), window: { beforeMs: 6_000, afterMs: 1_000 } });
// { known: false, reason: 'the current offer differs from its last logged change (seq 1): a write outside the changelog' }
```

## Related

- [History scan](02-history-scan.md): reads `after`, `before` and `since` from a stream.
- [Coverage](../orm-history/05-coverage.md) of `@spinajs/orm-history`: what moves `since` for ORM models.
