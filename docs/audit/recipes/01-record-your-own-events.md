# Record who did what in your own code

An invoice export, a refund, a reminder: business actions that no framework hook sees. Call `audit().record()` where they happen. The service adds who did it, when, from which address and in which request, and writes the event to a named trail. You choose per trail how hard it tries: fire and forget, refuse the action when the event cannot be stored, or commit the event together with the data change.

## When to use

- An action must be traceable later: "who exported these invoices", "who approved this refund".
- A refused attempt matters as much as a successful one (`outcome: 'denied'`).
- An event must exist exactly when the data change exists: written in the same transaction.

## What you need

- Packages: `@spinajs/audit`, `@spinajs/audit-orm` (the table store), `@spinajs/orm` and a driver
- A migration for every trail table except `audit_event`, which `@spinajs/audit-orm` migrates on `default`
- For retention: `@spinajs/scheduler`, and the import `@spinajs/audit-orm/scheduler`

## Steps

1. Configure a trail for the events you must not lose. `billing` below rejects: a write that cannot be stored throws into the caller. Without `table` the trail writes to `audit_billing`. `retentionDays` deletes events older than ten years.

```ts sample
// config/audit.ts
export default {
  audit: {
    trails: {
      billing: { onFailure: 'reject', retentionDays: 3650, retry: { attempts: 3, delay: '200ms' } },
    },
  },
};
```

2. Create the table of the trail. Extend `AuditTrailTableMigration` and name the table; the class adds the columns and indexes.

```ts sample
import { AuditTrailTableMigration } from '@spinajs/audit-orm';
import { Migration } from '@spinajs/orm';

@Migration('default')
export class AuditBilling_2026_12_13_00_00_00 extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_billing';
  }
}
```

3. Import the packages once, in the app's entry. `@spinajs/audit-orm` registers the table store; `@spinajs/audit-orm/scheduler` registers `AuditRetentionTask`, which prunes every trail that has `retentionDays`, daily, on the leader.

```ts sample
import '@spinajs/audit-orm';
import '@spinajs/audit-orm/scheduler';
```

4. Record the events. Pick the write mode by what the event is worth.

```ts sample
import { audit } from '@spinajs/audit';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('invoice')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public Status: string;

  public Total: number;
}

// The `default` trail does not reject: the call returns at once and the event is written in the background.
export async function sendReminder(invoice: Invoice): Promise<void> {
  await audit().record({ kind: 'action', action: 'invoice.reminder-sent', subject: { type: 'invoice', id: String(invoice.Id) } });
}

// `billing` rejects: the write is confirmed first, and AuditWriteFailed stops the export when it cannot be stored.
export async function exportInvoices(invoices: Invoice[]): Promise<string> {
  await audit().record({ kind: 'action', action: 'invoice.export', data: { count: invoices.length, format: 'csv' } }, { trail: 'billing' });
  return invoices.map((i) => `${i.Id};${i.Total}`).join('\n');
}

export async function refund(invoice: Invoice, amount: number, allowed: boolean): Promise<boolean> {
  const subject = { type: 'invoice', id: String(invoice.Id) };
  if (!allowed) {
    await audit().record({ kind: 'action', action: 'invoice.refund', outcome: 'denied', subject, data: { amount } }, { trail: 'billing' });
    return false;
  }

  // Transactional: the event is a row of this transaction and commits or rolls back with the status change.
  await Invoice.transaction(async (driver) => {
    invoice.Status = 'refunded';
    await invoice.update();
    await audit().record({ kind: 'action', action: 'invoice.refund', subject, data: { amount } }, { trail: 'billing', mode: 'transactional', transaction: driver });
  });
  return true;
}
```

## How it works

`record(input, options)` reads the trail from `audit.trails` on every call, stamps `id`, `at`, `actor`, `onBehalfOf`, `traceId`, `origin` and `tenant` from the registered `AuditContext` (by default the request's principal, trace id and client address), applies the trail's masking and hands the events to the trail's store.

| Mode | Default when | `record()` returns |
| --- | --- | --- |
| `deferred` | the trail's `onFailure` is `continue` | At once. Events are buffered and flushed every second; a crash loses the buffer. |
| `confirmed` | the trail's `onFailure` is `reject` | When the store confirmed the write, after up to `retry.attempts` tries within `audit.confirmTimeoutMs` (10000 ms). |
| `transactional` | never; pass `mode` and `transaction` | After the insert inside the caller's transaction. It always throws on failure. |

`options.onFailure` overrides the trail's for one call. Every lost event is logged on the logger `audit-pipeline`. Details: [Trails and guarantees](../01-trails-and-guarantees.md#write-modes).

## Variations

- **Several events at once.** Pass an array: `audit().record([a, b, c], { trail: 'billing' })`. Every event is checked before any is written.
- **Who the record is about.** Set `dataSubject: 'customer:42'` when the event concerns a person other than the row it names.
- **Your own time.** Pass `at` for an event imported from another system; the service stamps the current time otherwise.
- **No database.** `{ store: 'LogAuditStore' }` writes one log line per event on the logger `audit.<trail>`. Such a trail cannot be read back.
- **Another database or a central audit service.** A shipping trail buffers events next to your data and a task delivers them: see [Shipping](../06-shipping.md) and [Custom stores and sinks](../10-custom-stores-and-sinks.md).
- **Your own actor.** A worker outside a request records as the unattended principal. Register your own `AuditContext` to name it, or to fill `decisionId` and `idempotencyKey`:

```ts sample
import { AuditContext } from '@spinajs/audit';
import { DI } from '@spinajs/di';

export class ImportWorkerContext extends AuditContext {
  actor(): string {
    return 'service:invoice-import';
  }

  onBehalfOf(): string | undefined {
    return undefined;
  }

  traceId(): string | undefined {
    return undefined;
  }

  origin(): string | undefined {
    return undefined;
  }
}

DI.register(ImportWorkerContext).as(AuditContext);
```

## Pitfalls

- **A `continue` trail can lose events.** Deferred events are lost on a crash or when 10000 wait in the buffer. Put what you must keep on a `reject` trail or record it transactionally.
- **A `reject` trail is a dependency.** When its store is down, the actions that record to it fail. Use it for actions that must not happen unrecorded, not for everything.
- **`Promise.all` over `record()` inside a transaction.** One rejection returns while the other writes still run, and they can land after the transaction ended. Await each call, or use `Promise.allSettled`.
- **A confirmed write inside a transaction on Postgres, MySQL or MSSQL** takes a second connection from the pool and survives a rollback. On sqlite and PGlite it joins the open transaction and rolls back with it: record a refusal after the rolled-back transaction, as `refund` above does.
- **`kind: 'custom'` with `action: 'erasure'`** is reserved for the record `forget()` writes; `record()` refuses it with `AuditConfigError`.
- **Trail names.** A trail without `table` must be a plain identifier (`billing`, not `Billing` or `my-trail`), and an unknown option fails the boot.

## See also

- [Trails and guarantees](../01-trails-and-guarantees.md)
- [Actions](../04-actions.md#business-events)
- [Record requests, jobs, reads and logins without record() calls](02-record-requests-jobs-and-reads.md)
- [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md)
