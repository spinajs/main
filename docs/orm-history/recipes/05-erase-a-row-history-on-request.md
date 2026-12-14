# Erase a customer's history on request

A customer asks to be forgotten. Deleting the row is not enough: every entry of its history still holds the name, the email and every earlier value. `Customer.history().forget(id)` blanks the payloads of all the row's events and keeps who, when and what kind of change, so the timeline stays intact and a sealed trail still verifies.

## When to use

- A right-to-erasure request for a person whose data sits in a tracked model.
- A record that must leave the system, while the fact that it was changed, and by whom, must stay.

## What you need

- Packages: `@spinajs/orm-history`
- A model tracked with `@History()` in a trail with a table store (the default `history` trail is one) ([Keep a history of every change to a model](01-keep-a-history-of-a-model.md))
- The trail's table on the trail's own `connection` and on the model's connection

## Steps

1. Delete or anonymise the row first. A delete writes one more entry whose `before` is the row's last image: erasing before it would leave that copy behind.

2. Then call `forget(id)`. It returns the number of events it blanked.

3. Keep the request's outcome. `forget` writes an `erasure` record to the trail on its own, with the count, so the erasure itself stays auditable.

```ts sample
import { Model, ModelBase, Primary } from '@spinajs/orm';
import { History } from '@spinajs/orm-history';
import type { TrackedModel, TrackedRow } from '@spinajs/orm-history';

export interface Customer extends TrackedRow {}

@Model('customer')
@History()
export class Customer extends ModelBase<Customer> {
  declare static history: TrackedModel['history'];

  @Primary()
  public Id: number;

  public Name: string;

  public Email: string;
}

export async function eraseCustomer(id: number): Promise<number> {
  const customer = await Customer.get(id);
  if (customer) await customer.destroy();

  // Safe to repeat after a failure: events already blank are not blanked or counted again.
  return Customer.history().forget(id);
}

export async function isErased(id: number, at: Date): Promise<boolean> {
  const then = await Customer.history().asOf(id, at);
  return then.state === 'redacted' || then.state === 'absent';
}
```

After the call, `Customer.history().of(id)` still lists every entry, each with `redacted: true`, `before: null`, `after: null` and `changed: []`; `seq`, `at`, `op`, `actor`, `onBehalfOf` and `traceId` stay. `asOf` answers `redacted` where it answered `present`, and `absent` after the delete.

## How it works

`forget` runs `audit().trail(name).forget({ type: <entity>, id }, source)` on two connections: first the trail's own `connection`, then the model's, once when they are the same. Each blanks the payload of every event of that subject, including reads and actions other producers recorded about it, and keeps each event's `data_hash`, so a seal over it still verifies. Each records an `erasure` event (`kind: 'custom'`, `action: 'erasure'`, `data: { redacted: <count> }`), which is not an entry of the row.

Details: [`forget`](../03-as-of-and-erasure.md#forget), [Erasure](../../audit/08-erasure.md).

## Variations

- On a loaded row: `customer.history().forget()`.
- A model tracked by `registerHistory()` or a rule: `historyOf(Model).forget(id)`.
- Erase a subject on every connection that holds the trail's table, also the rows of other models that share the entity name and id: `audit().trail('history').forget({ type: 'customer', id: '7' })` without a `source`.

## Pitfalls

- `forget` does not delete the row, and does not erase copies outside the trail: logs, backups, exports, other tables.
- The id is compared byte for byte as the database returns the key: `forget('1 ')` on an integer key erases nothing and returns 0, and a `char(n)` key needs its padding.
- A subject has no connection in it. Two models with the same table name or `entity` on different connections share subject ids, and `forget` on one also blanks the other's rows of that id on the trail's own connection. Give such models distinct `entity` names.
- When the model's connection fails after the trail's own was erased, the call rejects and the trail's connection stays blanked. Call `forget` again.
- A trail that cannot be read from the application (`LogAuditStore`, a shipping trail without a reader) refuses `forget` with `AuditNotSupported`.
- Inside a tenant scope of `@spinajs/tenancy-orm`, `forget` is refused with `NotSupported`: call it outside a scope or inside `runAcrossTenants(reason)`.
- When the model's connection and the trail's own are two connections on one shared PGlite instance (`Options.Shared`), call `forget` outside a transaction on either: the erasure on the other waits for that transaction to end.

## See also

- [As-of and erasure](../03-as-of-and-erasure.md)
- [Erasure](../../audit/08-erasure.md)
- [Read a row as it was at a past date](03-read-a-row-as-it-was.md)
- [Find who changed a row and what else they changed](04-find-who-changed-what.md)
