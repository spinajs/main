# Create test rows with model factories

Most tests need a few rows that differ in one or two columns. Define a factory once per model with values that are valid and unique; each test then creates the rows it needs and names only the columns that matter to it.

## When to use

- Several tests insert rows of the same model and copy the same object literals.
- Unique columns (`Email`, `Login`, `Sku`) need a different value in every row.
- A test needs unsaved models too, for example to check validation before a save.

## What you need

- Packages: `@spinajs/testing-orm`, `@spinajs/testing`, `@spinajs/orm`
- A test database per test: see [Give each test its own migrated database](01-fresh-database-per-test.md).

## Steps

1. Call `defineFactory(Model, ({ seq }) => values)` at module scope. `seq` is 1 for the first model the factory makes, then 2, 3, ...
2. In a test, `create(overrides)` saves one model, `createMany(n, overrides)` saves `n`, and `build(overrides)` returns an unsaved one. Overrides win over the definition.
3. Assert on what the code under test returns.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { Connection, Migration, Model, ModelBase, OrmDriver, OrmMigration, Primary } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';
import { createTestDatabase, defineFactory, type TestDatabase } from '@spinajs/testing-orm';

@Connection('default')
@Model('customers')
class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string;

  public Tier: string;
}

@Migration('default')
export class CreateCustomers_2026_12_13_11_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('customers', (table) => {
      table.increments('Id');
      table.string('Email', 255).notNull().unique();
      table.string('Name', 255).notNull();
      table.string('Tier', 16).notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('customers').ifExists();
  }
}

const customers = defineFactory(Customer, ({ seq }) => ({
  Email: `customer${seq}@test.dev`,
  Name: `Customer ${seq}`,
  Tier: 'basic',
}));

// the code under test
async function premiumEmails(): Promise<string[]> {
  const premium = await Customer.where('Tier', 'premium').orderBy('Id');
  return premium.map((c) => c.Email);
}

describe('premiumEmails', function () {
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

  it('lists premium customers only', async () => {
    await customers.createMany(3);
    const vips = await customers.createMany(2, { Tier: 'premium' });

    expect(await premiumEmails()).to.deep.equal(vips.map((c) => c.Email));
  });

  it('counts from 1 again in every test database', () => {
    const draft = customers.build({ Name: 'Ann' });

    expect([draft.Email, draft.Name, draft.Id]).to.deep.equal(['customer1@test.dev', 'Ann', null]);
  });
});
```

## How it works

- `create()` builds the model from the definition, the overrides on top, and saves it with `save()`, through the unit of work. The returned model carries its generated key.
- `createMany()` saves the models one after the other, so sequence numbers and generated keys follow the same order.
- Every `createTestDatabase()` sets all sequences back to 0. Values the definition derives from `seq` are unique within one database, and a test sees the same values however many tests ran before it.

Details: [Model factories](../02-factories.md), [Unit of work](../../orm/07-unit-of-work.md).

## Variations

- **Share factories between test files.** Define them in one module, for example `test/factories.ts`, and import it where needed. `factory(Customer)` returns the definition registered for a model, for helpers that get only the model class:

  ```ts sample
  import type { Constructor } from '@spinajs/di';
  import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
  import { defineFactory, factory } from '@spinajs/testing-orm';

  @Connection('default')
  @Model('tags')
  class Tag extends ModelBase<Tag> {
    @Primary()
    public Id: number;

    public Name: string;
  }

  defineFactory(Tag, ({ seq }) => ({ Name: `tag-${seq}` }));

  export async function createSome<M extends ModelBase>(model: Constructor<M>, n: number): Promise<M[]> {
    return await factory(model).createMany(n);
  }

  export const tags = () => createSome(Tag, 3);
  ```

- **Rows that belong to another row.** `for(relation, owner)` sets the foreign key of a belongs-to relation; see [Create rows together with their owner](03-create-rows-with-their-owner.md).

## Pitfalls

- **`factory(Model)` with no definition** throws `InvalidArgument` (`no factory defined for ...`). The module that calls `defineFactory()` has to be imported first.
- **Two definitions for one model.** The later `defineFactory()` replaces the first in `factory()`; the first one still works where it is referenced. Keep one per model.
- **`build()` does not save.** Its key stays `null`, and the database has no row until you save it yourself.
- **Constant values in unique columns.** A definition such as `Email: 'a@test.dev'` fails the second `create()` with a unique violation. Derive unique values from `seq`.

## See also

- [Model factories](../02-factories.md)
- [Create rows together with their owner](03-create-rows-with-their-owner.md)
- [Give each test its own migrated database](01-fresh-database-per-test.md)
- [Map a table to a model and query it](../../orm/recipes/01-model-a-table-and-query-it.md)
