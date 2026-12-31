# `@spinajs/audit-orm`

Keeps the audit trails of `@spinajs/audit` in database tables, through the ORM. It adds reading by model and row, retention, shipping to another database or service, and sealed trails that show later changes. The guides are part of the `@spinajs/audit` documentation.

## Install

```sh
npm install @spinajs/audit @spinajs/audit-orm
```

Import `@spinajs/audit-orm` before the ORM resolves. Its migrations create the table `audit_event` of the `default` trail on the `default` connection. Every other trail needs a [migration of its own](../audit/01-trails-and-guarantees.md#tables).

## Features

### Store and read

| Feature | What it does |
| --- | --- |
| [Trail tables](../audit/01-trails-and-guarantees.md#tables) | `TableAuditStore` and the migration class that creates the table of a trail |
| [Writes in a transaction](../audit/01-trails-and-guarantees.md#write-modes) | An event commits or rolls back together with the change it describes |
| [Events of a model or row](../audit/02-reading-the-trail.md#modelaudit-rowaudit-and-auditof) | `auditOf()`, and `Model.audit()` and `row.audit()` on `@Auditable()` models |
| [Read auditing](../audit/03-read-auditing.md) | `@AuditReads()` records who read the rows of a model |

### Keep, move and prove

| Feature | What it does |
| --- | --- |
| [Retention](../audit/01-trails-and-guarantees.md#retention) | `pruneAudit()` deletes events older than `retentionDays` |
| [Shipping](../audit/06-shipping.md) | Moves events to an archive table or through a queue to an audit service |
| [Sealing](../audit/07-integrity-and-verification.md) | Seals events into a hash chain, so a later change can be found |
| [`spinajs audit:verify`](../audit/07-integrity-and-verification.md#spinajs-auditverify) | Checks the seals of a trail from a terminal or CI |
| [Erasure](../audit/08-erasure.md) | Blanks the payloads about one subject and keeps the events |

## Quick start

A trail with its own table, its migration, and one event written and read back:

```ts sample
import { audit } from '@spinajs/audit';
import { AuditTrailTableMigration } from '@spinajs/audit-orm';
import { Migration } from '@spinajs/orm';

// config/audit.ts
export default {
  audit: { trails: { billing: { onFailure: 'reject', retentionDays: 3650 } } },
};

@Migration('default')
export class AuditBilling_2026_12_01_00_00_00 extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_billing';
  }
}

export async function markPaid(invoiceId: string) {
  const subject = { type: 'invoice', id: invoiceId };
  await audit().record({ kind: 'action', action: 'invoice.paid', subject }, { trail: 'billing' });
  return audit().trail('billing').of(subject);
}
```

## Not in this package

- The changes of a model's rows: [`@spinajs/orm-history`](../orm-history/README.md) records them on a trail of this package.
- A trail that goes to the log: `LogAuditStore` is part of [`@spinajs/audit`](../audit/README.md).

## Entry points

| Import | Needs | Holds |
| --- | --- | --- |
| `@spinajs/audit-orm` | | Stores, readers, migrations, `auditOf`, retention, shipping, sealing |
| `@spinajs/audit-orm/scheduler` | `@spinajs/scheduler` | Retention every 24 hours, shipping every 10 seconds, sealing every 60 seconds |
| `@spinajs/audit-orm/queue` | `@spinajs/queue` | `QueueAuditSink` and `consumeAuditBatches()` |

Nothing prunes, ships or seals on its own. Import `@spinajs/audit-orm/scheduler`, or call `pruneAudit()`, `shipAudit()` and `sealAudit()` from your own job. These functions and `auditBacklog()` start the ORM when nothing has started it, so a job can also be a command or a script.

## Related packages

- [`@spinajs/audit`](../audit/README.md): the event, the trails and all guides; [recipes](../audit/recipes/README.md) and [limits](../audit/09-limits.md).
- [`@spinajs/scheduler`](../scheduler/README.md): runs the maintenance tasks on one replica.
- [`@spinajs/audit-scheduler`](../audit-scheduler/README.md): records scheduler actions; not the same as the `/scheduler` entry point here.
