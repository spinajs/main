# Page and stream large result sets

An order list with thousands of rows needs stable pages for the UI, and a nightly export needs every row without loading them all into memory. Use `paginate()` for pages with opaque `next` / `previous` cursors, and `stream()` to iterate a result one batch at a time.

## When to use

- An API lists rows page by page and new rows arrive while users page through it: `skip()` would repeat or skip rows, a cursor does not.
- A job reads a whole table (export, re-index, migration of data) and must keep memory flat.

## What you need

- Packages: `@spinajs/orm` and a driver
- `NOT NULL` columns to order by; the primary key is added as the tie-breaker

## Steps

1. Return one page and its cursors from the list endpoint. The client sends `next` back as `after` for the following page, or `previous` as `before` to go back.

2. Iterate the export with `for await`. Each batch is hydrated, and its relations are populated, before the loop sees its rows.

   ```ts sample
   import { Connection, CreatedAt, HasMany, KeysetPage, Model, ModelBase, Primary, Relation } from '@spinajs/orm';
   import { DateTime } from 'luxon';

   @Connection('default')
   @Model('order_lines')
   export class OrderLine extends ModelBase<OrderLine> {
     @Primary()
     public Id: number;

     public order_id: number;

     public Sku: string;

     public Quantity: number;
   }

   @Connection('default')
   @Model('orders')
   export class Order extends ModelBase<Order> {
     @Primary()
     public Id: number;

     public Status: string;

     @CreatedAt()
     public CreatedAt: DateTime;

     @HasMany(OrderLine, { foreignKey: 'order_id' })
     public Lines: Relation<OrderLine, Order>;
   }

   export async function openOrdersPage(after?: string, before?: string): Promise<KeysetPage<Order>> {
     return await Order.where('Status', 'open').paginate({
       orderBy: [['CreatedAt', 'desc']],
       limit: 50,
       after,
       before,
     });
   }

   export async function exportOpenOrders(write: (line: string) => Promise<void>): Promise<number> {
     let exported = 0;

     // one query per batch for the orders and one for their lines, never one per row
     for await (const order of Order.where('Status', 'open').orderBy('Id').populate('Lines').stream({ batchSize: 200 })) {
       const items = order.Lines.reduce((sum, line) => sum + line.Quantity, 0);
       await write(`${order.Id};${order.CreatedAt.toISODate()};${items}`);
       exported++;
     }

     return exported;
   }
   ```

   A page is `{ items, next, previous }`. `next` is `null` on the last page and `previous` is `null` on the first.

## How it works

- `paginate()` orders by `orderBy` plus the primary key and reads `limit` rows past the cursor: `WHERE (CreatedAt < ?) OR (CreatedAt = ? AND Id > ?)`. Its cost does not grow with the page number, and rows inserted between requests do not shift the pages.
- A cursor is base64url JSON of the order values of the row it was made from, plus a hash of the order. A cursor made for another `orderBy`, or one that does not decode, throws `InvalidCursor`, which `@spinajs/http` answers with 400.
- `stream()` reads from a server-side cursor where the driver has one (PostgreSQL, PGlite, MySQL, MSSQL, SQLite in WAL mode with read handles). Elsewhere, and always inside a transaction, it pages by keyset like `paginate()`, which is why the export has an `orderBy('Id')`.
- Leaving the loop early (`break`, `return`, a throw) releases the cursor and the pooled connection.

Details: [Keyset pagination](../21-keyset-pagination.md), [Streams](../20-streams.md).

## Variations

- Mixed directions: `orderBy: [['Status', 'asc'], ['CreatedAt', 'desc']]`.
- Narrow the columns of a page with `select()` or `columns()`; the order columns and the key are added for the cursors.
- A small admin table with page numbers: `Order.all(page, perPage)` adds `take(perPage).skip(page * perPage)`, `page` zero-based.
- Count for a "1 234 orders" label: `Order.count((query) => { query.where('Status', 'open'); })`.

## Pitfalls

- `paginate()` sets the order and the limit itself. A query with its own `order()`, `take()`, `skip()`, `first()`, `distinct()` or `groupBy()` is refused.
- An order column the model describes as nullable throws `InvalidArgument` before the first page. Order by `NOT NULL` columns.
- A cursor is checked, not signed: a client can craft a start position. Never rely on it to hide rows; put the restriction in the query's `where()`.
- A stream on a server cursor holds one pooled connection until the loop ends. A loop body that queries the same connection needs `Pool.Max` of 2 or more, or it waits for ever.
- Rows inserted or changed while a stream runs may or may not appear, depending on where they sort.

## See also

- [Keyset pagination](../21-keyset-pagination.md)
- [Streams](../20-streams.md)
- [Query builder](../05-query-builder.md)
