# Create rows together with their owner

An order needs a customer, a comment needs a post. `for(relation, owner)` derives a factory whose models point at an owner through a belongs-to relation: an owner you pass, or one its own factory creates on the first `create()` and every later model of that factory shares.

## When to use

- The rows under test have a `NOT NULL` foreign key, and the owner's own columns do not matter to the test.
- A test needs several children of one parent, or children of two different parents.
- Suites share a factory such as "orders of one customer" and every test database needs its own customer.

## What you need

- Packages: `@spinajs/testing-orm`, `@spinajs/testing`, `@spinajs/orm`
- A `@BelongsTo` relation on the child model: see [Relations](../../orm/06-relations.md).
- A factory for each model: see [Create test rows with model factories](02-create-test-rows-with-factories.md).

## Steps

1. Pass the child's belongs-to relation name and the owner's factory: `orders.for('Customer', customers)`. Keep the returned factory: its first `create()` creates one customer, and every later order of that factory belongs to it.
2. Pass a saved model instead when the test needs a particular owner: `orders.for('Customer', ann)`.
3. Create the children with `create()` or `createMany()`.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { BelongsTo, Connection, Migration, Model, ModelBase, OrmDriver, OrmMigration, Primary, SingleRelation } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';
import { createTestDatabase, defineFactory, type TestDatabase } from '@spinajs/testing-orm';

@Connection('default')
@Model('customers')
class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('default')
@Model('orders')
class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public CustomerId: number;

  public Total: number;

  @BelongsTo(Customer, 'CustomerId', 'Id')
  public Customer: SingleRelation<Customer>;
}

@Migration('default')
export class CreateOrders_2026_12_13_12_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('customers', (table) => {
      table.increments('Id');
      table.string('Name', 255).notNull();
    });
    await connection.schema().createTable('orders', (table) => {
      table.increments('Id');
      table.int('CustomerId').notNull();
      table.int('Total').notNull();
      table.foreignKey('CustomerId').references('customers', 'Id');
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('orders').ifExists();
    await connection.schema().dropTable('customers').ifExists();
  }
}

const customers = defineFactory(Customer, ({ seq }) => ({ Name: `Customer ${seq}` }));
const orders = defineFactory(Order, ({ seq }) => ({ Total: seq * 10 }));

// one customer per test database, created by the first order
const ordersOfOneCustomer = orders.for('Customer', customers);

// the code under test
async function totalSpent(customerId: number): Promise<number> {
  const placed = await Order.where('CustomerId', customerId);
  return placed.reduce((sum, o) => sum + o.Total, 0);
}

describe('totalSpent', function () {
  this.timeout(30000);

  let db: TestDatabase;
  let app: TestApp;

  beforeEach(async () => {
    db = await createTestDatabase();
    app = await createTestApp({ config: { db: { Connections: [db.config] } } });
    await db.migrate(app.container);
  });

  afterEach(async () => {
    await app.dispose();
    await db.dispose();
  });

  it('sums the orders of one customer', async () => {
    const placed = await ordersOfOneCustomer.createMany(3);

    expect(await Customer.all()).to.have.length(1);
    expect(await totalSpent(placed[0].CustomerId)).to.equal(10 + 20 + 30);
  });

  it('ignores the orders of other customers', async () => {
    const ann = await customers.create({ Name: 'Ann' });
    await orders.for('Customer', ann).create({ Total: 99 });
    await ordersOfOneCustomer.createMany(2);

    expect(await totalSpent(ann.Id)).to.equal(99);
  });
});
```

The second test creates a new customer for `ordersOfOneCustomer`: the one of the first test lived in a database that is gone.

## How it works

- `for()` looks the relation up in the model's descriptor and keeps its foreign key and the owner's key column. The models it makes get `ForeignKey = owner[PrimaryKey]`, here `CustomerId = customer.Id`.
- A factory owner is created once, on the first `create()` of the factory `for()` returned, and that promise is shared by every later `create()`. `createTestDatabase()` forgets it, so a module-scope factory like `ordersOfOneCustomer` creates a fresh owner in each test database.
- Values are layered: the definition, then the owner keys, then the overrides. A `CustomerId` in the overrides wins over the owner's.
- A child factory shares its sequence with the factory it came from: `orders` and `ordersOfOneCustomer` count together.

Details: [Model factories](../02-factories.md).

## Variations

- **Several owners.** `for()` returns a factory, so it chains: `lines.for('Order', orders).for('Product', products)` sets both foreign keys.
- **An owner with an owner.** Pass a factory that has its own `for()`: `orders.for('Customer', customers.for('Company', companies))` creates the company, then the customer, then the orders.
- **One owner per call.** Every `for()` call makes its own owner. Call `orders.for('Customer', customers)` inside the test when each test step needs a different customer.

## Pitfalls

- **`build()` with a factory owner** leaves the foreign key unset: the owner is created only by `create()`. `build()` sets the key only when you pass a saved model.
- **A relation that is not belongs-to.** `for()` throws `InvalidArgument` (`<Model>.<relation> is not a belongs-to relation`) for a has-many relation or a misspelled name. The name is a string, so the compiler does not catch a typo; a module-scope `for()` throws when the file is loaded. Create children from the child's factory, never from the parent's.
- **Expecting one owner across `for()` calls.** Two calls of `orders.for('Customer', customers)` create two customers. Keep the returned factory and reuse it.

## See also

- [Model factories](../02-factories.md)
- [Create test rows with model factories](02-create-test-rows-with-factories.md)
- [Relations](../../orm/06-relations.md)
- [Load an order with its customer and lines](../../orm/recipes/02-load-related-records.md)
