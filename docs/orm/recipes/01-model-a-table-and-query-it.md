# Map a table to a model and query it

You have a `products` table and want typed reads and writes without hand-written SQL. Declare a model class over the table, boot the `Orm` once, and query through the model's static methods.

## When to use

- You start a service on top of an existing or new table.
- You want timestamps, soft delete and hidden columns handled for you instead of in every query.

## What you need

- Packages: `@spinajs/orm`, a driver (`@spinajs/orm-sqlite` here; `@spinajs/orm-mysql`, `@spinajs/orm-postgres` or `@spinajs/orm-mssql` work the same), `luxon`
- A `db.Connections` entry in your configuration. See [Connections](../01-connections.md#configuration).
- The `products` table. Create it with a migration: see [Change the schema with a migration](08-change-the-schema-with-a-migration.md).

## Steps

1. Configure the connection. Any config file the configuration loads works, for example `config/db.js` in your project:

   ```js
   export default {
     db: {
       DefaultConnection: 'main',
       Connections: [
         {
           Name: 'main',
           Driver: 'orm-driver-sqlite',
           Filename: 'data/shop.sqlite',
         },
       ],
     },
   };
   ```

   `db.DefaultConnection` stores the `main` connection under the extra name `default` as well, so models can say `@Connection('default')` and a later switch of database is a config change.

2. Declare the model and the queries you need. Decorators describe the key and the columns the ORM manages; every other column is read from the table when the ORM boots.

   ```ts sample
   import { Connection, CreatedAt, Hidden, Model, ModelBase, Primary, SoftDelete, UpdatedAt } from '@spinajs/orm';
   import { DateTime } from 'luxon';

   @Connection('default')
   @Model('products')
   export class Product extends ModelBase<Product> {
     @Primary()
     public Id: number;

     public Sku: string;

     public Name: string;

     public Price: number;

     public Stock: number;

     // never leaves the service in dehydrate() or toJSON()
     @Hidden()
     public PurchasePrice: number;

     @CreatedAt()
     public CreatedAt: DateTime;

     @UpdatedAt()
     public UpdatedAt: DateTime;

     @SoftDelete()
     public DeletedAt: DateTime;
   }

   export async function findBySku(sku: string): Promise<Product | undefined> {
     return await Product.where('Sku', sku).first();
   }

   export async function lowStock(): Promise<Product[]> {
     return await Product.where('Stock', '<', 5).orderBy('Stock').take(20);
   }

   export async function countInStock(): Promise<number> {
     return await Product.count((query) => {
       query.where('Stock', '>', 0);
     });
   }

   export async function addProduct(sku: string, name: string, price: number): Promise<Product> {
     // INSERT; Id, CreatedAt and the constant table defaults are on the returned model
     return await Product.create({ Sku: sku, Name: name, Price: price, Stock: 0 });
   }

   export async function reprice(id: number, price: number): Promise<Product> {
     const product = await Product.getOrFail(id);
     product.Price = price;

     // UPDATE of Price and UpdatedAt only: the model diffs itself against what it read
     await product.update();
     return product;
   }

   export async function discontinue(id: number): Promise<void> {
     // an UPDATE of DeletedAt; every later select skips the row
     await Product.destroy(id);
   }
   ```

3. Boot the ORM once, before any model is used. Importing the driver package registers its driver class.

   ```ts sample
   import '@spinajs/orm-sqlite';
   import { DI } from '@spinajs/di';
   import { Orm } from '@spinajs/orm';

   export async function startDatabase(): Promise<Orm> {
     return await DI.resolve(Orm);
   }
   ```

   `DI.resolve(Orm)` opens every connection, checks that no migration is pending, reads each model's table and installs the static methods (`where`, `getOrFail`, `create`, ...).

## How it works

- `@Model('products')` registers the class; `Orm.resolve()` reads the table's columns with `driver.schema().tableInfo()` and merges them with the decorated ones. A column you do not declare as a property is still hydrated and written.
- `where()`, `query()` and `select()` return a lazy builder; `await` runs it and hydrates rows into `Product` instances. `getOrFail()` throws `OrmNotFoundException`, which [`@spinajs/orm-http`](../../orm-http/README.md) answers with 404.
- Every loaded model keeps a snapshot of what it read. `update()` and `save()` write only the columns that differ, and stamp `@UpdatedAt` when something changed.
- `@SoftDelete()` turns `destroy()` into an `UPDATE` and adds `DeletedAt IS NULL` to every select of the model.

Details: [Models](../02-models.md), [Model API](../03-model-api.md), [Query builder](../05-query-builder.md).

## Variations

- Read soft-deleted rows for an audit screen: `Product.select().withDeleted().where('Sku', sku)`.
- Insert unless the primary key or a unique column already holds the value: `Product.insert({ Sku: 'TEA-01', Name: 'Green tea', Price: 4, Stock: 0 }, InsertBehaviour.InsertOrIgnore)`. With an array, `insert()` accepts only the default `InsertBehaviour.None`.
- Find or create by a unique column: `Product.getOrCreate(null, { Sku: 'TEA-01', Name: 'Green tea', Price: 4, Stock: 0 })` looks the row up by every unique column present in the data and inserts it when nothing matches.
- A client-generated UUID key: `@Primary({ generated: 'uuid' })` fills the key at construction, so you know it before the insert. Composite keys repeat `@Primary()` on each column. See [Primary key strategies](../02-models.md#primary-key-strategies).
- Hide rows without deleting them: `@Archived()` and `model.archive()`, read back with `withArchived()`.
- Let the compiler check column names and value types in `where()`: see [Typed queries](../18-typed-queries.md).

## Pitfalls

- Model statics throw `OrmException` (`<Model>.<method>(): the Orm has not installed the model methods of <Model>; ...`) until `DI.resolve(Orm)` has finished. Resolve the `Orm` in your bootstrap and `await` it first.
- `@CreatedAt()`, `@UpdatedAt()` and `@SoftDelete()` need the property typed as Luxon's `DateTime`. `DateTime | null` reflects as `Object` and throws when the class loads, except with `@SoftDelete({ nullable: true })`.
- Without `@Primary()` the model has no key, even when the table has one: `get()`, `getOrFail()` and `destroy(id)` throw.
- `@Ignore()` does not hide a value from responses. Use `@Hidden()` for that.
- With the default `db.StrictTableCheck: true`, a model whose table does not exist fails the boot. Apply the migration first.

## See also

- [Connections](../01-connections.md)
- [Models](../02-models.md)
- [Load an order with its customer and lines](02-load-related-records.md)
