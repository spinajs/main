# Load an order with its customer and lines

An order page needs the order, its customer and every line with its product. Declare the relations once on the models, then load the whole tree with `populate()` in a fixed number of queries, whatever the number of lines.

## When to use

- A response or a report needs rows of several tables that point at each other.
- You want to filter by related rows ("customers with an open order") without loading them.

## What you need

- Packages: `@spinajs/orm` and a driver
- A booted `Orm`: see [Map a table to a model and query it](01-model-a-table-and-query-it.md)
- Foreign key columns in the tables: `orders.customer_id`, `order_lines.order_id`, `order_lines.product_id`

## Steps

1. Declare the relations and the reads. `@BelongsTo` is the side that holds the foreign key; `@HasMany` is the list on the other side.

   ```ts sample
   import { BelongsTo, Connection, HasMany, Model, ModelBase, Primary, Relation, SingleRelation } from '@spinajs/orm';

   @Connection('default')
   @Model('customers')
   export class Customer extends ModelBase<Customer> {
     @Primary()
     public Id: number;

     public Name: string;

     public Vip: boolean;

     // Order is declared further down: name it, the Orm resolves it at boot
     @HasMany('Order', { foreignKey: 'customer_id' })
     public Orders: Relation<Order, Customer>;
   }

   @Connection('default')
   @Model('products')
   export class Product extends ModelBase<Product> {
     @Primary()
     public Id: number;

     public Name: string;
   }

   @Connection('default')
   @Model('order_lines')
   export class OrderLine extends ModelBase<OrderLine> {
     @Primary()
     public Id: number;

     public order_id: number;

     public product_id: number;

     public Quantity: number;

     @BelongsTo(Product, 'product_id')
     public Product: SingleRelation<Product>;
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

     @HasMany(OrderLine, { foreignKey: 'order_id' })
     public Lines: Relation<OrderLine, Order>;
   }

   export async function orderPage(orderId: number): Promise<Order> {
     // one SELECT joining customers, one for the lines, and the line products joined into that one
     return await Order.where('Id', orderId).populate('Customer').populate('Lines.Product').firstOrFail();
   }

   export async function openOrdersWithVipFlag(): Promise<Order[]> {
     // every open order; Customer is filled only when the customer is a VIP
     return await Order.where('Status', 'open').populate('Customer', function () {
       this.whereOnJoin(function () {
         this.where('Vip', true);
       });
     });
   }

   export async function customersWithOpenOrders(): Promise<Customer[]> {
     // an EXISTS sub-query: no order is loaded
     return await Customer.query().whereExist('Orders', function () {
       this.where('Status', 'open');
     });
   }

   export async function linesOf(order: Order): Promise<number> {
     // lazy: load a relation of a model you already hold
     await order.Lines.populate();
     return order.Lines.length;
   }
   ```

2. Read the loaded data. A `SingleRelation` holds the target in `Value`; a list relation is an array.

   ```ts sample
   import { BelongsTo, Connection, HasMany, Model, ModelBase, Primary, Relation, SingleRelation } from '@spinajs/orm';

   @Connection('default')
   @Model('customers')
   export class Customer extends ModelBase<Customer> {
     @Primary()
     public Id: number;

     public Name: string;
   }

   @Connection('default')
   @Model('order_lines')
   export class OrderLine extends ModelBase<OrderLine> {
     @Primary()
     public Id: number;

     public order_id: number;

     public Quantity: number;
   }

   @Connection('default')
   @Model('orders')
   export class Order extends ModelBase<Order> {
     @Primary()
     public Id: number;

     public customer_id: number;

     @BelongsTo(Customer, 'customer_id')
     public Customer: SingleRelation<Customer>;

     @HasMany(OrderLine, { foreignKey: 'order_id' })
     public Lines: Relation<OrderLine, Order>;
   }

   export async function summary(orderId: number): Promise<string> {
     const order = await Order.where('Id', orderId).populate('Customer').populate('Lines').firstOrFail();
     const items = order.Lines.reduce((sum, line) => sum + line.Quantity, 0);

     return `${order.Customer.Value?.Name ?? 'unknown customer'}: ${items} item(s)`;
   }
   ```

   `order.dehydrateWithRelations()` turns the whole tree into plain data for a response, `@Hidden()` columns left out.

## How it works

1. `populate('Customer')` on a `@BelongsTo` adds a `LEFT JOIN` to the same query; the joined columns are nested back into `order.Customer.Value`.
2. `populate('Lines')` on a `@HasMany` runs one extra query after the orders are hydrated: `WHERE order_id IN (<all order keys>)`. That is one query per relation, not one per order.
3. A dotted path (`'Lines.Product'`) populates the first relation and nests the rest inside it.
4. `whereExist()` compiles the relation into a correlated `EXISTS` sub-query; it works on update and delete builders too.

Details, including default key names and every relation object method: [Relations](../06-relations.md).

## Variations

- Many-to-many through a junction table: `@HasManyToMany(OrderTag, Tag)` on `Order`, where `OrderTag` has a `@BelongsTo` to both sides. Change the links with `order.Tags.set(tags)` and `await order.Tags.sync()`. See [Replace an order's tags](../06-relations.md#replace-an-orders-tags).
- A tree of one table (categories, comment threads): `@Recursive()` above a self-referencing `@HasMany` loads every level with one recursive CTE. See [Load a category tree](../06-relations.md#load-a-category-tree).
- A relation no foreign key describes ("each customer's open orders"): `@Query(callback, mapper)` runs one query for all owners and splits the rows in memory. See [Relations](../06-relations.md#attach-each-customers-open-orders-with-a-custom-query).
- Behaviour on a list, such as an order total: type the property as your own `OneToManyRelationList` subclass. See [Add behaviour to a relation list](../06-relations.md#add-behaviour-to-a-relation-list).
- Filter the related rows: a callback on a `@HasMany` populate (`populate('Lines', function () { this.where('Quantity', '>', 0); })`) narrows the lines, never the orders.

## Pitfalls

- A `where()` inside a `@BelongsTo` populate callback filters the parent rows: orders without a matching customer disappear. Put the condition in `whereOnJoin()` to keep them.
- Declare `@Primary()` above the relation properties. Relation decorators read the key when they run, in property order.
- Type a list relation as `Relation<Target, Owner>`, not `Target[]`, or no relation list is created.
- A relation whose target class is declared later in the file needs the class name as a string (`@HasMany('Order', ...)`).
- `populate()` hides soft-deleted and archived related rows; a belongs-to then leaves the relation empty and keeps the owner. Call `withDeleted()` / `withArchived()` in the populate callback to load them: `populate('Lines', function () { this.withDeleted(); })`.

## See also

- [Relations](../06-relations.md)
- [Query builder: joins](../05-query-builder.md#joins)
- [Save an order and its lines in one call](03-save-a-model-graph.md)
