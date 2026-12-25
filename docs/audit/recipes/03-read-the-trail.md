# Show a record's history, a user's activity and one request

A support ticket asks "who refunded invoice 42?", a security review asks "what did this account do last week?", an incident asks "what happened in this request?". `audit().trail(name)` answers each with one call, and `@Auditable()` puts the history of a row on the model itself. A cursor read pages through the whole trail for a forwarder or a report.

## When to use

- A screen or an endpoint shows the history of one object.
- You review everything one principal did in a time window.
- You follow one request across HTTP actions, reads and jobs by its trace id.
- Another system takes every new event: a SIEM, a data warehouse, a nightly report.

## What you need

- Packages: `@spinajs/audit`, `@spinajs/audit-orm`, `@spinajs/orm`
- Trails whose store has a reader: a table trail (the default) or a shipping trail with a `reader`. `LogAuditStore` cannot be read back.
- Events recorded as in [Record who did what in your own code](01-record-your-own-events.md) or by the producers of [recipe 02](02-record-requests-jobs-and-reads.md)

## Steps

1. Read by subject, by actor or by trace. Each call returns one page, oldest first unless `order: 'desc'`, at most `limit` events (default 100, at most 1000).

```ts sample
import { audit } from '@spinajs/audit';
import type { StoredAuditEvent } from '@spinajs/audit';

export async function invoiceHistory(id: string): Promise<readonly StoredAuditEvent[]> {
  return audit().trail('billing').of({ type: 'invoice', id }, { order: 'desc', limit: 50 });
}

export async function refundsBy(actor: string, from: Date, to: Date): Promise<readonly StoredAuditEvent[]> {
  return audit().trail('billing').byActor(actor, { actions: ['invoice.refund'], from, to, limit: 200 });
}

// A trace id is 32 lowercase hex digits; each trail is read on its own.
export async function oneRequest(traceId: string): Promise<StoredAuditEvent[]> {
  const [billing, medical] = await Promise.all([audit().trail('billing').byTrace(traceId), audit().trail('medical').byTrace(traceId)]);
  return [...billing, ...medical].sort((a, b) => a.at.getTime() - b.at.getTime());
}
```

2. Put the history on the model. `@Auditable()` adds `Model.audit(trail?)` and `row.audit(trail?)`; the interface merged with the class and the `declare static` line give them their types. The subject type is the table name and the id the primary key, so the events of recipe 01, recorded as `{ type: 'invoice', id: String(invoice.Id) }`, are found here.

```ts sample
import { Auditable, auditOf } from '@spinajs/audit-orm';
import type { AuditableModel, AuditableRow } from '@spinajs/audit-orm';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

export interface Invoice extends AuditableRow {}

@Connection('default')
@Model('invoice')
@Auditable()
export class Invoice extends ModelBase<Invoice> {
  declare static audit: AuditableModel['audit'];

  @Primary()
  public Id: number;

  public Status: string;
}

@Connection('default')
@Model('customer')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;
}

export async function invoiceTimeline(invoice: Invoice) {
  const billing = await invoice.audit('billing').entries({ limit: 50 });
  const refunds = await Invoice.audit('billing').of(invoice.Id, { actions: ['invoice.refund'], order: 'desc' });
  // auditOf() reads a model without the mark, here every customer event after seq 1000.
  const customers = await auditOf(Customer).since(1000, { source: 'default' });
  return { billing, refunds, customers };
}
```

3. Page through a trail with `since(seq)`. Keep the `seq` of the last event you handled and pass it on the next run.

```ts sample
import { audit } from '@spinajs/audit';
import type { StoredAuditEvent } from '@spinajs/audit';

export async function forward(lastSeq: number, send: (events: readonly StoredAuditEvent[]) => Promise<void>): Promise<number> {
  let cursor = lastSeq;
  for (;;) {
    const page = await audit().trail('billing').since(cursor, { limit: 500 });
    if (page.length === 0) return cursor;
    await send(page);
    cursor = page[page.length - 1].seq;
  }
}
```

## How it works

`trail(name)` resolves the trail's store and asks it for its reader; `TableAuditReader` of `@spinajs/audit-orm` queries the trail table through the indexes the migration created: `(subject_type, subject_id, seq)`, `(subject_type, seq)`, `(actor, seq)`, `trace_id` and `at`.

Every `AuditQuery` takes `kinds`, `actions`, `subjectType`, `from` and `to` (both inclusive, on `at`), `afterSeq`, `beforeSeq`, `order`, `limit` and `source`. A read returns `StoredAuditEvent`s: the event plus `seq`, its position in the table, and `redacted`, true when an erasure blanked its `data`. The payload comes back as canonical JSON, keys sorted. Details: [Reading the trail](../02-reading-the-trail.md).

## Variations

- **Events about rows of one model.** `byActor()`, `byTrace()` and `since()` take `subjectType: 'invoice'` to narrow by type.
- **Your own subject ids.** Name the subjects of events you record about rows with `auditSubjectType(Model)` and `auditSubjectId(key)` of `@spinajs/audit-orm`; they give what `Model.audit()` and `row.audit()` look up, also for composite, binary and uuid keys.
- **Who read a record.** Reads recorded by `@AuditReads` come back with `kinds: ['read']`, as above.
- **A trail on several connections.** Transactional events sit on the connection of each audited write. Pass `source: '<connection>'` to read one; `seq` orders one connection only.
- **Row states, not events.** For "what did this invoice look like on 1 March", use `Invoice.history().asOf(id, day)` of [`@spinajs/orm-history`](../../orm-history/README.md).

## Pitfalls

- **Reads are not authorized.** Whoever can call `audit().trail()` reads every event of the trail. Guard the route or service that exposes it.
- **Deferred events show up late.** On a `continue` trail an event is written about one second after `record()` returned. A read right after the call may miss it.
- **Inside a tenant scope** a read of a table trail throws `NotSupported` when `@spinajs/tenancy-orm` is installed: the table holds every tenant's events. Read with no scope or in `runAcrossTenants(reason)`, and filter on `event.tenant`.
- **Exact matching.** Subjects and actors compare byte for byte: `ABC` is not `abc`, and `'42 '` is not `'42'`.
- **`limit` above 1000** is refused with `AuditConfigError`; page with `since()` or `afterSeq`, or newest first with `order: 'desc'` and `beforeSeq` ([Newest first, page by page](../02-reading-the-trail.md#newest-first-page-by-page)).
- **A merged read refuses `afterSeq` and `beforeSeq`.** When the model's connection is not the trail's, `Model.audit()` reads both and merges by `at`; pass `source` to page one of them.

## See also

- [Reading the trail](../02-reading-the-trail.md)
- [Read auditing](../03-read-auditing.md#reading-the-events)
- [Limits](../09-limits.md)
- [Keep secrets out of the trail and erase a person's data](04-mask-and-erase.md)
