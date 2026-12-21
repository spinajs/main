# Save an order and its lines in one call

Placing or editing an order touches several rows: the order, new lines, changed lines, removed lines. Build or edit the object graph in memory and call `save()` once. The ORM works out the inserts, updates and deletes, orders them so parents come first, and runs them in one transaction.

## When to use

- A form or an API call edits a parent and its children together.
- You want only changed columns written, and removed children deleted or detached by a rule you declare once.

## What you need

- Packages: `@spinajs/orm` and a driver
- Models with relations: see [Load an order with its customer and lines](02-load-related-records.md)

## Steps

1. Declare what happens to a line removed from an order with `orphan` on the `@HasMany`. `order_lines.order_id` is `NOT NULL`, so detaching is not possible: delete the line.

2. Build a new graph, or load one, change it and save it.

   ```ts sample
   import { BelongsTo, Connection, HasMany, IModelChange, ISaveResult, Model, ModelBase, OrphanPolicy, Primary, Relation, SingleRelation } from '@spinajs/orm';

   @Connection('default')
   @Model('customers')
   export class Customer extends ModelBase<Customer> {
     @Primary()
     public Id: number;

     public Email: string;
   }

   @Connection('default')
   @Model('order_lines')
   export class OrderLine extends ModelBase<OrderLine> {
     @Primary()
     public Id: number;

     public order_id: number;

     public Sku: string;

     public Quantity: number;

     @BelongsTo('Order', 'order_id')
     public Order: SingleRelation<Order>;
   }

   @Connection('default')
   @Model('orders')
   export class Order extends ModelBase<Order> {
     @Primary()
     public Id: number;

     public customer_id: number;

     public Status: string;

     @BelongsTo(Customer, 'customer_id')
     public Customer: SingleRelation<Customer>;

     @HasMany(OrderLine, { foreignKey: 'order_id', orphan: OrphanPolicy.Delete })
     public Lines: Relation<OrderLine, Order>;
   }

   export async function placeOrder(customerId: number, skus: string[]): Promise<Order> {
     const customer = await Customer.getOrFail(customerId);

     const order = new Order({ Status: 'new' });
     order.Customer.attach(customer);

     // a new model's relations start unpopulated, and save() skips unpopulated relations
     order.Lines.Populated = true;
     for (const sku of skus) {
       order.Lines.push(new OrderLine({ Sku: sku, Quantity: 1 }));
     }

     // INSERT the order, then one INSERT per line with order_id taken from the new order key
     await order.save();
     return order;
   }

   export async function amendOrder(orderId: number, removeSku: string, bumpSku: string): Promise<{ result: ISaveResult; changes: IModelChange[] }> {
     const order = await Order.where('Id', orderId).populate('Lines').firstOrFail();

     order.Status = 'amended';
     order.Lines.remove((line) => line.Sku === removeSku);

     const bumped = order.Lines.find((line) => line.Sku === bumpSku);
     if (bumped) {
       bumped.Quantity += 1;
     }

     // what changed on the order itself, for an audit entry
     const changes = order.changeSet();

     // UPDATE orders (Status), UPDATE the bumped line (Quantity), DELETE the removed line
     const result = await order.save();
     return { result, changes };
   }
   ```

3. Read the outcome from the `ISaveResult` that `save()` returns: `Inserted`, `Updated`, `Deleted`, `SoftDeleted`, `JunctionInserted`, `JunctionUpdated` and `JunctionDeleted` counts.

## How it works

1. `save()` opens a transaction on the model's connection (a savepoint when one is already open).
2. It walks the graph from the root: every `@BelongsTo` with a value, and every `@HasMany` and `@HasManyToMany` whose `Populated` flag is `true`.
3. Each model is compared with the snapshot taken when it was read: no snapshot means insert, a difference means update. Removed members of a populated list become orphans, handled by the relation's `orphan` policy.
4. Inserts are sorted parents first, so a child gets its parent's generated key. Then updates, junction rows and orphans run.
5. Any failure rolls the whole graph back, and the models get back the values, snapshots and keys they had before the call, so you can fix the cause and call `save()` again.

Details: [Unit of work](../07-unit-of-work.md).

## Variations

- `OrphanPolicy` values: `Nullify` (the default, sets the foreign key to `NULL`), `Delete`, `SoftDelete` (stamps the child's `@SoftDelete` column) and `Disable` (leaves removed rows alone).
- Models edited across requests: `save({ reload: true })` re-reads every row in the transaction and writes only the columns you changed over what is there now.
- Many-to-many links in the same graph: populate the `@HasManyToMany` list, `push()` or `remove()` members, and `save()` writes and deletes junction rows. Target rows are never deleted.
- Preview the statements without touching the database with `SubjectBuilder` and `SubjectSorter`: see [Preview what save() would write](../07-unit-of-work.md#preview-what-save-would-write).
- Reject a save that would overwrite someone else's edit: add `@Version()`, see [Reject a stale edit](05-reject-a-stale-edit.md).

## Pitfalls

- Pushing onto a relation that was never populated inserts nothing. Set `Populated = true` on a new model's list, or load the list with `populate()` before editing it.
- `order.Lines.empty()` on a populated list removes every line on the next `save()`.
- Without an `orphan` option, a removed child of a `NOT NULL` foreign key makes `save()` throw: deleting rows is never inferred. Declare the policy.
- Set a `@BelongsTo` with `relation.attach(model)`, not by writing the foreign key column: the attached relation wins.
- All models in one graph must use the same connection. Save each connection's graph separately.
- `save()` does not throw when an update reaches no row. A row deleted meanwhile is not counted in `Updated` and the model keeps its change; use `@Version()` to have it throw.

## See also

- [Unit of work](../07-unit-of-work.md)
- [Relations](../06-relations.md)
- [Run several writes in one transaction](04-run-writes-in-a-transaction.md)
