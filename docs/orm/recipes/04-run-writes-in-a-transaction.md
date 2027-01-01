# Run several writes in one transaction

A checkout takes stock off each product and records the order. Either all of it happens or none of it. Wrap the work in `Model.transaction()`: every query inside the callback joins the transaction without passing a connection around, a throw rolls everything back, and side effects wait for the commit.

## When to use

- Several statements must succeed or fail together: a transfer, a checkout, a status change plus its log row.
- A side effect (an email, a queue message, a cache purge) must happen only when the data is really committed.
- One optional step may fail without undoing the rest.

## What you need

- Packages: `@spinajs/orm` and a driver
- Models on one connection: a transaction covers one connection only

## Steps

1. Put the work in a callback. Throwing anywhere inside it rolls back every statement it ran.

2. Queue side effects with `driver.Transactions.afterCommit()`; they run after the commit, and never after a rollback.

3. Wrap an optional step in a nested `transaction()` and catch its error. The nested call is a savepoint: its failure undoes only its own statements.

   ```ts sample
   import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

   @Connection('default')
   @Model('products')
   export class Product extends ModelBase<Product> {
     @Primary()
     public Id: number;

     public Stock: number;
   }

   @Connection('default')
   @Model('orders')
   export class Order extends ModelBase<Order> {
     @Primary()
     public Id: number;

     public customer_id: number;

     public Status: string;
   }

   @Connection('default')
   @Model('order_lines')
   export class OrderLine extends ModelBase<OrderLine> {
     @Primary()
     public Id: number;

     public order_id: number;

     public product_id: number;

     public Quantity: number;
   }

   @Connection('default')
   @Model('loyalty_points')
   export class LoyaltyPoints extends ModelBase<LoyaltyPoints> {
     @Primary()
     public Id: number;

     public customer_id: number;

     public Points: number;
   }

   export interface CartItem {
     productId: number;
     quantity: number;
   }

   export interface OrderNotifier {
     orderPlaced(orderId: number): Promise<void>;
   }

   export async function checkout(customerId: number, items: CartItem[], notifier: OrderNotifier): Promise<Order> {
     return await Order.transaction(async (driver) => {
       const order = await Order.create({ customer_id: customerId, Status: 'placed' });

       for (const item of items) {
         const product = await Product.getOrFail(item.productId);
         if (product.Stock < item.quantity) {
           throw new Error(`product ${product.Id} has only ${product.Stock} in stock`);
         }

         product.Stock -= item.quantity;
         await product.update();
         await OrderLine.create({ order_id: order.Id, product_id: product.Id, Quantity: item.quantity });
       }

       try {
         await driver.transaction(async () => {
           await LoyaltyPoints.create({ customer_id: customerId, Points: items.length });
         });
       } catch {
         // loyalty points are optional: the savepoint rolled back, the order stays
       }

       await driver.Transactions.afterCommit(() => notifier.orderPlaced(order.Id));
       return order;
     });
   }
   ```

## How it works

1. `Order.transaction(cb)` forwards to the `OrmDriver` of the model's connection, which begins a transaction and runs `cb` inside an `AsyncLocalStorage` context.
2. Every builder that executes inside `cb`, on that connection, reads the context and runs on the transaction's connection. Model statics, `save()` and relation writes join without any argument.
3. When `cb` resolves the driver commits; when it throws the driver rolls back and rethrows the original error.
4. A `transaction()` call inside an open one takes a savepoint (`sp_<n>`), releases it on success and rolls back to it on a throw. The outer transaction stays open.
5. `Transactions.afterCommit()` callbacks run in registration order once the outermost transaction committed, outside it. A rolled-back savepoint drops the callbacks queued inside it.

Details: [Transactions](../08-transactions.md).

## Variations

- Ask for an isolation level on the outermost call: `Order.transaction(cb, { isolation: 'SERIALIZABLE' })`. A level the driver does not list in `SupportedIsolationLevels` throws before anything runs; SQLite lists only `'SERIALIZABLE'`.
- Hold the driver yourself when you are not inside a model: `orm.Connections.get('default')!.transaction(cb)`, or `model.driver().transaction(cb)`.
- A service that must only run inside a caller's transaction calls `driver.Transactions.assertInTransaction('<operation>')`, which throws `InvalidOperation` otherwise, or `requireModelTransaction(Model, driver)`, which throws `TransactionRequired`.
- Keep other writers off a table between a check and the change that relies on it: `await driver.Transactions.lockTableShared('products')` inside the transaction. See [Shared table lock](../08-transactions.md#shared-table-lock).
- `TransactionAborted` means the database ended the transaction itself (a MySQL deadlock, for example). Retry the whole `transaction()` call.

## Pitfalls

- Two checkouts can read the same `Stock` and both pass the check. Add `@Version()` to `Product` so the second `update()` fails instead of overselling: see [Reject a stale edit](05-reject-a-stale-edit.md).
- Run nested transactions and `save()` calls inside one transaction one after another, with `await` in a loop, as the checkout does. `Promise.all` gains nothing: savepoints of one transaction share one connection and take turns. A savepoint that waits for work of the enclosing transaction never resolves. See [Transactions: important behaviour](../08-transactions.md#important-behaviour).
- `await` everything inside the callback. A promise you do not wait for (`void log.insert()`) may run after the commit, outside the transaction.
- A query on another connection inside the callback does not join the transaction and is not rolled back with it.
- A rollback restores the database, not the models in memory. Reload a model before you use it again after a failed transaction.
- On SQLite and PGlite, outermost transactions on one connection queue behind each other. A callback that waits for another outermost transaction on the same connection never resolves.

## See also

- [Transactions](../08-transactions.md)
- [Save an order and its lines in one call](03-save-a-model-graph.md)
- [Reject a stale edit with optimistic locking](05-reject-a-stale-edit.md)
