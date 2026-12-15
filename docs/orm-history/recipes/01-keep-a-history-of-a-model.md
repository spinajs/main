# Keep a history of every change to a model

Support asks "who set this customer to the free plan, and when?" and the table only holds the current row. Mark the model with `@History()`: every insert, update and delete through the ORM is then recorded as an entry of an audit trail, in the same transaction as the write, so the row and its entry commit or roll back together.

## When to use

- You need to answer "what did this row look like before, and who changed it" without writing change-log code in every service.
- You want history that cannot drift from the data: a rolled-back write leaves no entry, a committed one always has one.
- A model of another package (users, settings) must be tracked without editing its class.

## What you need

- Packages: `@spinajs/orm` with a driver, `@spinajs/orm-history` (it brings `@spinajs/audit` and `@spinajs/audit-orm`)
- A model with a single-column string or integer primary key
- The package's migrations applied: `npx spinajs migrate-up` creates `orm_history`, `history_coverage` and `audit_event` on the `default` connection

## Steps

1. Mark the model with `@History()` and add the two declarations that type `Customer.history()` and `customer.history()`: an interface of the same name that extends `TrackedRow`, and a `declare static history` line. Use `exclude` for columns that change often and say nothing (a last-seen timestamp).

2. Track a model you cannot decorate with `registerHistory()`, called once in your application.

3. Write through the model as usual. Nothing else changes in your services.

```ts sample
import { Hidden, Model, ModelBase, Primary } from '@spinajs/orm';
import { History, historyOf, registerHistory } from '@spinajs/orm-history';
import type { HistoryEntry, TrackedModel, TrackedRow } from '@spinajs/orm-history';

export interface Customer extends TrackedRow {}

@Model('customer')
@History({ exclude: ['LastSeenAt'] })
export class Customer extends ModelBase<Customer> {
  declare static history: TrackedModel['history'];

  @Primary()
  public Id: number;

  public Name: string;

  public Plan: string;

  @Hidden()
  public ApiKey: string;

  public LastSeenAt: Date;
}

// Stands for a model that another package declares: it cannot carry the two declarations.
@Model('workspace_settings')
export class WorkspaceSettings extends ModelBase<WorkspaceSettings> {
  @Primary()
  public Id: number;

  public Locale: string;
}

registerHistory(WorkspaceSettings);

export async function moveToPlan(id: number, plan: string): Promise<void> {
  const customer = await Customer.getOrFail(id);
  customer.Plan = plan;
  await customer.update();
}

export async function planChanges(id: number): Promise<readonly HistoryEntry[]> {
  return Customer.history().of(id, { changed: ['Plan'] });
}

export async function settingsChanges(id: number): Promise<readonly HistoryEntry[]> {
  return historyOf(WorkspaceSettings).of(id);
}
```

After `moveToPlan(7, 'free')` the trail `history` holds one more event for the subject `{ type: 'customer', id: '7' }`:

```json
{ "before": { "Plan": "pro" }, "after": { "Id": 7, "Name": "Acme", "Plan": "free" }, "changed": ["Plan"] }
```

`after` holds the whole row without the excluded `LastSeenAt` and the `@Hidden()` `ApiKey`, whose value is never stored; a change of `ApiKey` is still named in `changed`. Values are what the driver returned (a date as ISO text), and the keys come back sorted ([The event](../01-tracking-models.md#the-event)).

4. Run `npx spinajs migrate-up` as a deploy step. Until the three migrations have run, `Orm.resolve()` refuses to boot with `PendingMigrationsException` (with `db.MigrationCheck` at its default `'fail'`).

## How it works

`@spinajs/orm` reads the rows before and after each statement built on a model ([Write capture](../../orm/25-write-capture.md)). History turns each changed row into an `AuditInput` of `kind: 'data'` with `action` `insert`, `update`, `delete`, `soft_delete` or `restore`, and records it with `audit().record` inside the write's transaction. The audit service stamps the actor, the trace id and the client address from the request, so history itself passes no user. An update that changes nothing, or changes only excluded columns, writes no entry.

Details: [Tracking models](../01-tracking-models.md).

## Variations

- Record only some columns: `@History({ columns: ['Plan', 'Status'] })`. An update that writes none of them is not recorded. `columns` and `exclude` cannot be combined.
- Store a `@Hidden()` column's value too: `@History({ hidden: 'record' })`. By default it is named in `changed`, its value is never stored.
- Send a model to a trail of its own, with its own table and retention: `@History({ trail: 'billing' })`, configured under `audit.trails.billing`. That trail's table needs a migration, a subclass of `AuditTrailTableMigration` ([Who migrates the trail table](../01-tracking-models.md#who-migrates-the-trail-table)).
- Track models by configuration instead of decorators, for example every model of the application:

  ```ts
  // config/audit.ts
  export default {
    audit: {
      data: {
        rules: [{ models: ['Customer', 'Order'], trail: 'billing' }, { models: '*' }],
      },
    },
  };
  ```

  A model matched only by a rule has no typed `history()`: read it with `historyOf(Model)`. `@History(false)` opts a model out of every rule.

## Pitfalls

- Only writes built on a tracked model are recorded. Raw SQL, `driver.insert()` and other builders without a model, `ON DELETE CASCADE` and triggers leave no entry ([Limits](../04-limits.md#what-is-not-recorded)).
- A write fails when its entry cannot be written (`AuditWriteFailed`, for example when the trail table is missing on the model's connection), and the row is not written either.
- An update that changes the primary key of a tracked row is refused with `HistoryWriteError`: delete the row and insert a new one.
- A multi-row insert whose keys the driver does not report records a `lost` marker instead of its rows. Set `audit.data.onUnknownKeys: 'throw'` to refuse such inserts ([Inserts whose keys are not reported](../01-tracking-models.md#inserts-whose-keys-are-not-reported)).
- Composite primary keys and `@Uuid()` keys stored as bytes are not tracked: the first write of such a model with its own `@History()` fails with `HistoryConfigError`.
- `@History()` without the two declarations does not compile. A model with its own member or a column named `history` collides with the installed `history()`.

## See also

- [Tracking models](../01-tracking-models.md)
- [Show the change timeline of a row](02-show-the-change-timeline-of-a-row.md)
- [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md)
- [Trails and guarantees](../../audit/01-trails-and-guarantees.md)
