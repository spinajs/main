# Retention

A personal column marked with a `retention` is blanked that long after its row was created; the rows of a model marked
`@PersonalData.Model({ erase: 'delete', retention })` are deleted. `applyRetention()` does it once; the subpath
`@spinajs/privacy/scheduler` runs it daily, and `@spinajs/privacy/tenancy/scheduler` runs it inside each tenant for the
tenant models.

```ts
import { CreatedAt, Model, ModelBase, Primary } from '@spinajs/orm';
import { PersonalData } from '@spinajs/privacy';
import { DateTime } from 'luxon';

@Model('contacts')
export class Contact extends ModelBase<Contact> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', retention: '2y' }) public Phone: string | null;
  @CreatedAt() public CreatedAt: DateTime;
}

@PersonalData.Model({ erase: 'delete', retention: '1y', retentionFrom: 'SubscribedAt' })
@Model('newsletters')
export class Newsletter extends ModelBase<Newsletter> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', erasedValue: '' }) public Email: string;
  public SubscribedAt: DateTime;
}
```

```ts
import '@spinajs/privacy/scheduler'; // declares the schedule privacy.retention

import { applyRetention } from '@spinajs/privacy';

const result = await applyRetention({ scope: 'global' });
// { blanked: { Contact: 4 }, deleted: { Newsletter: 1 }, failed: {} }
```

`blanked` and `deleted` count the rows written per model; a model that wrote none is left out.

## From when it counts

Retention counts from the model's `@CreatedAt` column, or from the column `retentionFrom` names. It does not count from
`UpdatedAt`: a status sync that touches a row every month would otherwise keep its personal data forever. For "two
years after the contact data last changed", keep that time in a column of your own and name it:

```ts
@PersonalData({ category: 'contact', retention: '2y', retentionFrom: 'ContactChangedAt' })
public Phone: string | null;
```

A row whose `from` column is `NULL` never expires.

## What a run writes

Per model, with its retention:

1. The keys of the expired rows (the `from` column older than now minus the retention) are read inside
   `captureReadScope()`, so an authorization filter of the ORM hides none of them, `privacy.retention.batch` rows per
   statement.
2. A row whose personal columns already hold their erased values is skipped, so a daily run writes only new expiries and
   the history trail records only real changes.
3. The columns are blanked to their erased values, or the rows of an `erase: 'delete'` model are deleted, as the caller,
   in one transaction of the model's connection. Each write repeats the cutoff, so a row whose `from` column moved past
   it since the read (a contact changed, a newsletter re-subscribed) is left as it is. Inside the transaction the written
   keys are read again: a row still expired and not erased (a filter of the caller kept it from the write), or a row
   still referencing a deleted row (also one written since the read), fails the model and rolls its transaction back.
4. `retained` is told to the `PrivacyListener`s, awaited, with the keys of the written rows as text
   (`{ type: 'retained', model, table, keys }`); `@spinajs/privacy/audit` forgets their history with it
   ([Audit trail](08-audit.md#retention)). They are told after the commit: a failing listener fails the model, and its
   rows stay written, so the result can name a model in both `blanked` and `failed`.

A column retention blanks that column only; a model retention blanks every personal column of the row, or deletes it. A row
past both a model retention of an `erase: 'delete'` model and a column retention is deleted, not blanked first.

On SQLite a `from` column stored as SQL text (`2024-06-01 00:01:00`, as `DEFAULT CURRENT_TIMESTAMP` and raw inserts
write it) compares as text against the ISO cutoff, so its row can expire up to a day early. The ORM writes ISO text;
store the column that way or as a number.

### Deleted rows and the keys that point at them

Before deleting rows, retention looks at every model with a relation into the deleted model (rule 10 of the
[cascade plan](02-cascade-plan.md)):

| The referencing key | Retention |
| --- | --- |
| nullable (`NewsletterTag.NewsletterId`) | sets it to `NULL` first, whoever's row holds it, inside the delete's transaction and only for the rows still expired when it reads them there; a row refreshed between that read and the delete whose references it set to `NULL` fails the model, and the nullify rolls back; a refreshed row without references is kept. On another connection it runs in its own transaction just before the delete, from keys read again, so only a row refreshed in between loses the reference. The run then fails the model with those rows and the referencing rows set to `NULL`, also when the model fails for another reason, so the references can be restored by hand; the model's other rows stay deleted and it shows in both `deleted` and `failed` |
| `NOT NULL` | fails the model: `references-deleted-rows` |
| nullability unknown (table info not loaded) | fails the model: `unknown-nullability` |
| held by a tenant model, for a model of the global run | fails the model before any write: the global run reads no tenant's rows, so it could not clear them. Blank the deleted model instead (`erase: 'blank'`, which also makes erasure blank its rows rather than delete them) or make the deleted model a tenant model |
| held by a global model, for a tenant model's delete | fails the model before any write: inside one tenant its keys can also name other tenants' rows (as erasure refuses, see [Erasure, tenant scope](04-erasure.md#tenant-scope)). Blank the model instead (`erase: 'blank'`) or make the referencing model a tenant model |

Make the key nullable to let the rows go: retention deletes the rows of the expired model only, never the rows that
reference them.

A key into a column other than the primary key (`SubscriptionNote.SubscriptionEmail` into `Subscription.Email`) is
matched against the value the deleted row holds when the transaction reads it again (on another connection: when it
is read again just before that connection's nullify), not the value the run planned with: a reference to an email changed during the run is set to `NULL`, and one to the email it held before is left,
since that value may belong to another row by then.

Where the connection supports row locks (PostgreSQL, MySQL, SQL Server), the transaction's read of the rows it is about
to delete locks them (`FOR UPDATE`): a writer that changes such a row waits until the delete commits or rolls back,
so a value or a `from` column changed after that read cannot slip past the nullify and the delete. A row written after it that references a deleted row is still caught by the check after the delete, which fails the model. On SQLite the transaction's first write locks the
database, which has the same effect.

## Refusals and failures

A run refuses before any write, with `PrivacyConfigError`:

- when an `@spinajs/orm-history` observer keeps the history of a model retention writes and no required listener that
  erases audit payloads is registered: `retention would leave personal data in the history trail (Contact); import
  @spinajs/privacy/audit`;
- when `@spinajs/tenancy-orm` is installed and `@spinajs/privacy/tenancy` is not imported;
- for `scope: 'tenant'` outside a tenant scope or across tenants.

A model that fails (a blocked key, a write a filter cut short, a required listener that failed on `retained`, a
statement tenancy-orm refused) does not stop the others. After the last model the run rejects with `RetentionFailed`;
its `result.failed` names each failed model with its reason. The rows of a model whose only failure was a listener are
already written: retention does not write them again, so their history stays until the listener's own store is
repaired and cleaned (the next run tells it nothing about them).

To run retention by hand, for example after a failed run, use `spinajs privacy:retention` (see
[CLI commands](07-cli.md#privacyretention)).

## The schedule

```ts
import '@spinajs/privacy/scheduler';
```

declares `PrivacyRetentionTask` under the name `privacy.retention`: every 24 hours on the leader, a run that is still
going skips the next one, and a missed run runs once. A `scheduler.schedules` entry of the same name overrides the
timing:

```ts
export default {
  scheduler: { schedules: [{ name: 'privacy.retention', cron: '0 3 * * *' }] },
};
```

The task runs `applyRetention({ scope: 'global' })`: the personal models that are not tenant models. The run's result is
stored on the run, a failed run's too.

## Tenant models

A tenant model's statements run inside one tenant only, so its retention runs once inside each tenant:

```ts
import '@spinajs/tenancy/scheduler'; // the tenant source: which tenants are active
import '@spinajs/privacy/scheduler'; // privacy.retention: the models that are not tenant models
import '@spinajs/privacy/tenancy/scheduler'; // privacy.retention.tenants: the tenant models, inside each tenant
```

`PrivacyTenantRetentionTask` (`privacy.retention.tenants`) runs every 24 hours on the leader, like `privacy.retention`,
with `tenancy: 'each'`; a `scheduler.schedules` entry named `privacy.retention.tenants` overrides its timing. The
scheduler runs one instance inside every active tenant, and each runs `applyRetention({ scope: 'tenant' })`, the
tenant models of that tenant only. A suspended tenant has no instance: its expired rows stay until it is active again,
and its first run is then the next occurrence. The subpath imports `@spinajs/privacy/tenancy`, so tenant models are told apart
whenever the task is declared. Without a tenant source the scheduler logs an error at boot and the task never runs. An
app with tenancy but no scheduler imports `@spinajs/privacy/tenancy` alone.

```ts
@Tenant()
@Model('shipments')
export class Shipment extends ModelBase<Shipment> {
  @PersonalData({ category: 'address', retention: '7y' }) public DeliveryAddress: string | null;
}
// Inside acme, the run blanks acme's shipments older than seven years; globex's rows wait for globex's run.
```

## Configuration

| Key | Meaning | Default |
| --- | --- | --- |
| `privacy.retention.batch` | rows per statement when a run reads and writes | `500` |
