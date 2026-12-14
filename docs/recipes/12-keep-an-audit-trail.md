# Keep an audit trail and row history for compliance

Answer the auditor's three questions from data the app records by itself: who changed this row, what did it look like on a given day, and what did this person do. Every write to a tracked model is recorded in the write's own transaction, every changing HTTP request becomes an event with its redacted body, business actions are recorded where they happen, and a customer's personal data can be erased from the history on request.

## When to use

- Regulations or customers require a record of who changed financial or personal data, and when.
- Support needs "what did this order look like before the change" without restoring a backup.
- A data subject asks for erasure, and the history must keep the fact of a change without its content.

## What you need

- Packages: `@spinajs/audit`, `@spinajs/audit-orm`, `@spinajs/orm-history`, `@spinajs/audit-http`, `@spinajs/scheduler` (for retention), `@spinajs/orm` with a driver
- The migrations applied: `npx spinajs migrate-up` creates `audit_event` (trail `default`) and `orm_history` (trail `history`) on the `default` connection.
- Signed-in users ([Sign users in and protect routes](02-sign-in-and-protect-routes.md)): the actor of each event is the request's principal.

## Steps

1. Import the packages in the app entry and configure the trails: how long each keeps events, and which requests are recorded.

```ts
import '@spinajs/audit-orm';
import '@spinajs/audit-orm/scheduler';
import '@spinajs/orm-history';
import '@spinajs/audit-http';
```

```ts
// src/config/audit.ts
export default {
  audit: {
    trails: {
      // row changes: ten years, then pruned by the daily retention task
      history: { retentionDays: 3650 },
      // requests and business actions: two years
      default: { retentionDays: 730 },
    },
    http: {
      methods: ['POST', 'PUT', 'PATCH', 'DELETE'],
      redact: ['password', 'token', 'secret', 'authorization', 'cookie', 'card', 'iban'],
    },
  },
  http: { routes: { middlewares: ['Audit'] } },
};
```

2. Mark the models whose rows need a history. The two `declare` lines give the class and its rows the typed `history()` members; they emit no code and are no columns.

```ts sample
import { Connection, Hidden, Model, ModelBase, Primary } from '@spinajs/orm';
import { History } from '@spinajs/orm-history';
import type { TrackedModel, TrackedRow } from '@spinajs/orm-history';

export interface Invoice extends TrackedRow {}

@Connection('default')
@Model('invoices')
@History()
export class Invoice extends ModelBase<Invoice> {
  declare static history: TrackedModel['history'];

  @Primary()
  public Id: number;

  public Status: string;

  public Total: number;
}

export interface Customer extends TrackedRow {}

@Connection('default')
@Model('customers')
// a login timestamp changes daily and says nothing about the customer
@History({ exclude: ['LastSeenAt'] })
export class Customer extends ModelBase<Customer> {
  declare static history: TrackedModel['history'];

  @Primary()
  public Id: number;

  public Name: string;

  public Email: string;

  // recorded as changed, its value never stored
  @Hidden()
  public TaxId: string;

  public LastSeenAt: Date;
}
```

3. Write as usual, and record the business action next to it. The row change is recorded inside the write's transaction; the action event names what happened in the domain's words.

```ts sample
import { audit } from '@spinajs/audit';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { History } from '@spinajs/orm-history';
import type { TrackedModel, TrackedRow } from '@spinajs/orm-history';

export interface Invoice extends TrackedRow {}

@Connection('default')
@Model('invoices')
@History()
export class Invoice extends ModelBase<Invoice> {
  declare static history: TrackedModel['history'];

  @Primary()
  public Id: number;

  public Status: string;

  public Total: number;
}

export async function approve(invoiceId: number, comment: string): Promise<void> {
  const invoice = await Invoice.getOrFail(invoiceId);
  invoice.Status = 'approved';
  // one orm_history row: before { Status: 'draft' }, after { ..., Status: 'approved' }, changed ['Status']
  await invoice.update();

  await audit().record({ kind: 'action', action: 'invoice.approved', subject: { type: 'invoices', id: String(invoiceId) }, data: { comment } });
}
```

4. Answer the questions. Each read is bounded and returns the stored events with their actor, time and trace id.

```ts sample
import { audit } from '@spinajs/audit';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { History } from '@spinajs/orm-history';
import type { TrackedModel, TrackedRow } from '@spinajs/orm-history';

export interface Invoice extends TrackedRow {}

@Connection('default')
@Model('invoices')
@History()
export class Invoice extends ModelBase<Invoice> {
  declare static history: TrackedModel['history'];

  @Primary()
  public Id: number;

  public Status: string;

  public Total: number;
}

export interface Customer extends TrackedRow {}

@Connection('default')
@Model('customers')
@History()
export class Customer extends ModelBase<Customer> {
  declare static history: TrackedModel['history'];

  @Primary()
  public Id: number;
}

/** Who changed the status of this invoice, newest first. */
export async function statusChanges(invoiceId: number) {
  return Invoice.history().of(invoiceId, { changed: ['Status'], limit: 50 });
}

/** The invoice as it stood at the end of the quarter. */
export async function invoiceAt(invoiceId: number, day: Date) {
  const then = await Invoice.history().asOf(invoiceId, day);
  return then.state === 'present' ? then.row : null;
}

/** Everything one person approved. */
export async function approvalsBy(actor: string) {
  return audit().trail('default').byActor(actor, { actions: ['invoice.approved'], limit: 100 });
}

/** Right to erasure: the history keeps that a change happened, not its content. */
export async function eraseCustomerHistory(customerId: number): Promise<number> {
  return Customer.history().forget(customerId);
}
```

## How it works

```mermaid
sequenceDiagram
  participant C as Client
  participant A as Audit middleware
  participant S as approve()
  participant O as ORM write capture
  participant T as orm_history
  participant E as audit_event
  C->>A: POST /invoices/17/approve
  A->>S: run the action
  S->>O: invoice.update()
  O->>T: row change, same transaction
  S->>E: invoice.approved action event
  A->>E: http POST event with status and redacted body
  A-->>C: 200
```

- Every event has one shape: `kind`, `action`, `subject`, `data`, and the `actor`, `onBehalfOf`, `traceId` and `origin` the audit context stamps from the request, so an impersonating admin is recorded as acting for the user. See [Trails and guarantees](../audit/01-trails-and-guarantees.md).
- `@spinajs/orm-history` observes the ORM's write capture: one read of the rows before and after each statement on a tracked model, recorded as a `data` event in the same transaction, so the history commits and rolls back with the row. `@Hidden()` columns are named in `changed` but their values are never stored. See [Tracking models](../orm-history/01-tracking-models.md).
- `asOf` replays the events of a row up to an instant; `forget` blanks the payloads of a subject and records an `erasure` event in their place. See [As-of and erasure](../orm-history/03-as-of-and-erasure.md).
- The `Audit` route middleware records each request it is mounted on as an `action` event, with keys such as `password` replaced by `[redacted]` and large bodies left out. See [`@spinajs/audit-http`](../audit-http/01-audit.md).
- Importing `@spinajs/audit-orm/scheduler` registers `AuditRetentionTask`, which the scheduler leader runs daily to prune events older than each trail's `retentionDays`.

## Variations

- **Logins and failed passwords.** `@spinajs/audit-authn` records every authentication event as a `security` event; see [Authentication events](../audit/05-authn.md).
- **Who read the data.** `@AuditReads()` records `read` events per row or per statement; see [Read auditing](../audit/03-read-auditing.md).
- **Tamper evidence.** A sealed trail chains its events by hash; `spinajs audit:verify` recomputes the chain. See [Integrity and verification](../audit/07-integrity-and-verification.md).
- **Ship events elsewhere.** A trail can buffer into an outbox and ship to an archive database or an audit service through the queue; see [Shipping](../audit/06-shipping.md).
- **A trail of your own.** `billing: { onFailure: 'reject' }` refuses the action when its event cannot be stored; its table `audit_billing` needs a migration that extends `AuditTrailTableMigration`. See [`@spinajs/audit`](../audit/README.md).
- **Only some columns.** `@History({ columns: ['Status', 'Total'] })` records just those, and an update that touches none of them records nothing.

## Pitfalls

- **Raw SQL is not captured.** History sees writes made through the ORM; `executeSql` and other programs leave no row change. See [Limits](../orm-history/04-limits.md).
- **Writes outside a request have no user.** A job or a script records the actor its `AuditContext` gives; run them with a principal of their own (`runAs`), or register an `AuditContext` that knows the actor.
- **No `Promise.all` over `record()` inside a transaction.** Joined writes run one after another; await each one before the transaction ends.
- **Erasure is not deletion.** `forget` keeps the events and their metadata (actor, time, action) and blanks the payloads. Pruning by `retentionDays` is what deletes.
- **Read the limits before you promise anything.** What a reader of the trail must not assume is listed in [Limits](../audit/09-limits.md) of the audit trail.

## See also

- [`@spinajs/audit`](../audit/README.md)
- [`@spinajs/orm-history`](../orm-history/README.md)
- [Reading the trail](../audit/02-reading-the-trail.md)
- [Coverage](../orm-history/05-coverage.md)
