# Find who changed a row and what else they changed

A price was set to zero overnight. The history of the product shows who did it; the next questions are "what else did that user change this week" and "what else did that same request write". Every entry carries the actor and the trace id the audit service stamped, so `byActor()` lists one principal's changes of a model, and the trail's `byTrace()` lists everything one request changed across models.

## When to use

- An incident review: one bad change, and you need its blast radius.
- A compliance report of the changes one user, service account or impersonating admin made.
- Showing a user their own recent edits.

## What you need

- Packages: `@spinajs/orm-history`, `@spinajs/audit`
- Models tracked with `@History()` in the built-in trail `history` on the `default` connection ([Keep a history of every change to a model](01-keep-a-history-of-a-model.md))
- Writes made inside requests, so the audit context knows the principal and the trace id

## Steps

1. Read the suspicious entry from the row's timeline: its `actor`, `onBehalfOf` and `traceId`.

2. List that actor's changes of the model in a time window with `byActor(actor, query)`.

3. List everything the same request wrote with `audit().trail('history').byTrace(traceId, { source: 'default', kinds: ['data'] })` and turn the events into history entries with `toHistoryEntry()`.

```ts sample
import { audit } from '@spinajs/audit';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import { History, toHistoryEntry } from '@spinajs/orm-history';
import type { HistoryEntry, TrackedModel, TrackedRow } from '@spinajs/orm-history';

export interface Product extends TrackedRow {}

@Model('product')
@History()
export class Product extends ModelBase<Product> {
  declare static history: TrackedModel['history'];

  @Primary()
  public Id: number;

  public Name: string;

  public Price: number;
}

export interface BlastRadius {
  change: HistoryEntry;
  sameActorProducts: readonly HistoryEntry[];
  sameRequest: readonly HistoryEntry[];
}

export async function investigatePriceChange(productId: number, from: Date, to: Date): Promise<BlastRadius | undefined> {
  const changes = await Product.history().of(productId, { changed: ['Price'], from, to });
  const change = changes.at(-1);
  if (!change) return undefined;

  const sameActorProducts = await Product.history().byActor(change.actor, { from, to, limit: 500 });

  let sameRequest: readonly HistoryEntry[] = [];
  if (change.traceId) {
    const events = await audit().trail('history').byTrace(change.traceId, { source: 'default', kinds: ['data'], limit: 1000 });
    sameRequest = events.flatMap((event) => toHistoryEntry(event) ?? []);
  }

  return { change, sameActorProducts, sameRequest };
}
```

## How it works

History passes no actor of its own. `audit().record` stamps each event from the `AuditContext`: by default `actor` is the principal key of the effective principal of the request (with `onBehalfOf` the person acting through it when impersonating or under `runAs`), `traceId` the request's trace id. A write outside any request is stamped with the unattended principal and no trace id.

`byActor(actor, query)` is a read of the model's trail on the model's connection, restricted to the model's row changes made by that principal key, in `seq` order. The trail's own `byTrace` and `since` read every `data` event, of every tracked model in that trail; `toHistoryEntry(event)` returns the entry of a row change and `undefined` for any other event. `source` names the connection the tracked models write on: a trail read without it covers the trail's own `connection`.

Details: [Reading history](../02-reading-history.md#across-entities), [Reading the trail](../../audit/02-reading-the-trail.md).

## Variations

- `byActor` takes the same query as `of`: `ops: ['delete']` lists what an actor deleted, `changed: ['Price']` what columns they touched.
- Every change in the trail after a cursor, across models: `audit().trail('history').since(after, { source: 'default', kinds: ['data'], limit: 1000 })`, then `toHistoryEntry`.
- Without `kinds: ['data']` and `toHistoryEntry`, `byTrace` also returns the reads, HTTP actions and business events other producers recorded in the same request, which tells you what the request was.
- Writes made by a job or a CLI command have no request: register your own `AuditContext` to stamp them with a principal you can search by ([The event](../../audit/01-trails-and-guarantees.md#the-event)).

## Pitfalls

- `actor` is a principal key as the trail stores it (`user:42`), not a user id. Pass `entry.actor` back as it is.
- `byActor` with `changed` reads every event of the actor on the model until `limit` entries match: bound it with `from` and `to`.
- `byActor` and `since` also list the entity's `lost` markers (`op: 'lost'`, `id: '*'`), which are not rows. Skip them or pass `ops`.
- `byTrace` refuses a trace id that is not 32 hex digits with `AuditConfigError`; `traceId` is `null` for a write outside a request.
- `seq` orders one connection. Models on different connections are separate streams: read each with its own `source`.
- The reads apply no authorization: an endpoint that exposes another user's changes checks access itself.

## See also

- [Reading history](../02-reading-history.md)
- [Show the change timeline of a row](02-show-the-change-timeline-of-a-row.md)
- [Reading the trail](../../audit/02-reading-the-trail.md)
- [`@spinajs/audit`](../../audit/README.md)
