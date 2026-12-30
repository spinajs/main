# Invalidate cached values when data changes

A cached invoice list must not outlive the write that changed an invoice. Give every cached value tags that name the rows it was built from, and invalidate those tags after each write. The cache never searches for entries: an invalidation moves the tags' versions, and every entry stored under an old version becomes a miss.

## When to use

- Values are cached for minutes or hours, but users must see their own writes at once.
- One write affects several cached views: the invoice, the customer's list, the totals.
- A batch job changes rows it cannot list one by one.

## What you need

- Packages: `@spinajs/cache`
- Cached reads that go through `wrap`, `set` or `lookup` (see [Cache an expensive computation](01-cache-a-computation.md)).

## Steps

1. Tag each cached value with the narrowest tags that cover what it read. The tag helpers write the four kinds of tags of a table:

   | Helper | Tag | Put it on |
   | --- | --- | --- |
   | `rowTag(table, key)` | `row:invoice:17` | A value read by primary key |
   | `partTag(table, column, value)` | `part:invoice:customer_id=5` | A value confined to one value of a column |
   | `anyTag(table)` | `any:invoice` | Every other read of the table: totals, searches, pages |
   | `bulkTag(table)` | `bulk:invoice` | Every row and partition value, next to its `rowTag` or `partTag` |

2. After a write commits, invalidate the tags it affects: the rows and partitions it changed, plus `anyTag`. A write whose rows you do not know (an `UPDATE ... WHERE`) invalidates `bulkTag` and `anyTag`.

```ts sample
import { anyTag, bulkTag, cache, partTag, rowTag } from '@spinajs/cache';

interface Invoice {
  id: number;
  customerId: number;
  total: number;
  status: 'open' | 'paid' | 'overdue';
  dueAt: Date;
}

const rows = new Map<number, Invoice>([[17, { id: 17, customerId: 5, total: 300, status: 'open', dueAt: new Date('2026-12-01') }]]);

const invoiceTags = (id: number) => [rowTag('invoice', String(id)), bulkTag('invoice')];
const customerTags = (customerId: number) => [partTag('invoice', 'customer_id', String(customerId)), bulkTag('invoice')];

export function getInvoice(id: number) {
  return cache().wrap(`invoice:${id}`, { ttl: '30m', tags: invoiceTags(id) }, async () => rows.get(id));
}

export function customerInvoices(customerId: number) {
  return cache().wrap(`invoices:customer:${customerId}`, { ttl: '10m', tags: customerTags(customerId) }, async () =>
    [...rows.values()].filter((invoice) => invoice.customerId === customerId),
  );
}

export function openTotal() {
  return cache().wrap('invoices:open-total', { ttl: '5m', tags: [anyTag('invoice')] }, async () =>
    [...rows.values()].filter((invoice) => invoice.status === 'open').reduce((sum, invoice) => sum + invoice.total, 0),
  );
}

export async function markPaid(id: number) {
  const invoice = rows.get(id);
  if (!invoice) {
    return;
  }
  rows.set(id, { ...invoice, status: 'paid' });
  await cache().invalidate([rowTag('invoice', String(id)), partTag('invoice', 'customer_id', String(invoice.customerId)), anyTag('invoice')]);
}

export async function markOverdue(before: Date) {
  for (const [id, invoice] of rows) {
    if (invoice.status === 'open' && invoice.dueAt < before) {
      rows.set(id, { ...invoice, status: 'overdue' });
    }
  }
  // The rows this statement changed are not listed: drop every row and partition value, and every other read.
  await cache().invalidate([bulkTag('invoice'), anyTag('invoice')]);
}
```

## How it works

Every tag has a version in the store. `wrap` reads the versions of the value's tags **before** it runs `compute()`, and the entry keeps those versions. A read returns the entry only while every one of them is still current. So a value computed from old rows and stored after the invalidation is stored already invalid:

```mermaid
sequenceDiagram
  participant Reader
  participant Cache
  participant Writer
  Reader->>Cache: wrap('invoice:17') reads version v1 of row:invoice:17
  Reader->>Reader: compute() reads the old row
  Writer->>Cache: invalidate(row:invoice:17) moves it to v2
  Reader->>Cache: stores the value under v1
  Reader->>Cache: next wrap('invoice:17') finds v1 is not v2, a miss
```

- `invalidate(tags)` bumps the tags in every configured cache of the process, also one this process has not used yet, so `cache('reports').invalidate(...)` and `cache().invalidate(...)` do the same.
- It publishes the tags on the message bus. Without a transport package they reach this process only; see [Invalidate cached values across worker threads](05-invalidate-across-worker-threads.md).
- An invalidation never throws. A store that refuses a bump is logged with `op: 'bump'`. This process then neither reads nor writes that store until the bump was sent to it, so its calls are misses meanwhile; see [Failures](../README.md#failures).
- A store may lose a version (the memory store forgets one `cache.maxTtl` after its last use). The tag then gets a new version, and an entry holding the lost one is a miss, never a stale hit.

See [Tags and versions](../README.md#tags-and-versions) for the full rules.

## Variations

- **Your own tags.** A tag is any string. Tag values by something other than a table when that is what changes: `catalog:published`, `exchange-rates`.
- **Drop one key.** `delete(key)` removes one entry of one cache. It reaches only that cache's store: the memory stores of other processes keep their copies. Prefer tags when the same data sits under several keys or in several processes.

## Pitfalls

- **Invalidate after the commit, not before.** A reader that runs between the bump and the commit reads the new versions and the old rows, and stores a stale value under the new versions. It stays until its `ttl` ends.
- **The tag text must match on both sides.** `rowTag('invoice', '17')` and `rowTag('invoices', '17')` are two tags. Build the tags of a table in one helper, as `invoiceTags` above does.
- **A value without tags is dropped only by its `ttl` or `delete`.** Tag every value that a write can change.
- **Tags are not scoped by tenant.** Invalidating `any:invoice` in one tenant bumps it for every tenant. That costs misses there and never shares a value; see [Cache per tenant](04-cache-per-tenant.md).

## See also

- [Tags and versions](../README.md#tags-and-versions)
- [Cache an expensive computation](01-cache-a-computation.md)
- [Invalidate cached values across worker threads](05-invalidate-across-worker-threads.md)
