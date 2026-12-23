# Refuse a DELETE without WHERE

`driver.del().from('sessions')` compiles to `DELETE FROM sessions` and empties the table: the shared delete compiler, unlike the update compiler, does not refuse a statement without a condition. This recipe swaps the delete compiler of one connection for one that refuses it before anything is sent.

## When to use

- A production database where a forgotten condition would delete every row.
- You want to change how one clause compiles on one connection, and keep the rest of the dialect as it ships. The same steps swap any compiler or statement.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-sql`, `@spinajs/di`, `@spinajs/exceptions`, the dialect driver (`@spinajs/orm-sqlite` in the sample)
- A connection in `db.Connections`, see [Connections](../../orm/01-connections.md)

## Steps

1. Subclass `SqlDeleteQueryCompiler`. Its `where()` compiles the builder's conditions; an empty `expression` means there are none.
2. Subclass the dialect's driver, give it a driver string of its own, and register the compiler as `DeleteQueryCompiler` in `resolve()`, **after** `super.resolve()`.

```ts sample
import { Container, Inject, Injectable, NewInstance } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { DeleteQueryCompiler } from '@spinajs/orm';
import { SqlDeleteQueryCompiler } from '@spinajs/orm-sql';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

@NewInstance()
@Inject(Container)
export class GuardedDeleteQueryCompiler extends SqlDeleteQueryCompiler {
  public compile() {
    if (this.where(this._builder).expression === '') {
      throw new InvalidOperation(`refusing DELETE without WHERE on table ${this._builder.Table}; add .where(true) to delete every row`);
    }

    return super.compile();
  }
}

@Injectable('orm-driver-sqlite-guarded')
@NewInstance()
export class GuardedSqliteDriver extends SqliteOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(GuardedDeleteQueryCompiler).as(DeleteQueryCompiler);
  }
}
```

3. Point the connection at the new driver string. Other connections keep the stock driver.

```ts
export default {
  db: {
    DefaultConnection: 'main',
    Connections: [
      { Driver: 'orm-driver-sqlite-guarded', Name: 'main', Filename: './data/app.sqlite' },
      { Driver: 'orm-driver-sqlite', Name: 'scratch', Filename: './data/scratch.sqlite' },
    ],
  },
};
```

4. Write deletes with a condition. Where every row must go on purpose, say so with `where(true)`, which compiles to `WHERE 1 = 1` on every dialect.

```ts sample
import { OrmDriver } from '@spinajs/orm';
import { DateTime } from 'luxon';

export async function purgeExpiredSessions(driver: OrmDriver): Promise<void> {
  // DELETE FROM `sessions` WHERE `ExpiresAt` < ?
  await driver.del().from('sessions').where('ExpiresAt', '<', DateTime.now());
}

export async function logEveryoneOut(driver: OrmDriver): Promise<void> {
  // DELETE FROM `sessions` WHERE 1 = 1
  await driver.del().from('sessions').where(true);
}
```

5. Pin the behaviour in a test: resolve `GuardedSqliteDriver` with a connection entry, as in [Check the SQL a query compiles to](01-check-the-sql-a-query-compiles-to.md), and expect `toDB()` to throw.

```ts
const driver = await DI.resolve(GuardedSqliteDriver, [{ Name: 'guard-test', Driver: 'orm-driver-sqlite-guarded', Filename: ':memory:' }]);

expect(() => driver.del().from('sessions').toDB()).to.throw(InvalidOperation);
expect(driver.del().from('sessions').where(true).toDB().expression).to.equal('DELETE FROM `sessions` WHERE 1 = 1');
```

## How it works

- `Orm` resolves each connection's `Driver` string to a driver class and constructs it with the connection entry. Each driver owns a child container: `OrmDriver.resolve()` creates it, `SqlDriver.resolve()` registers the shared `Sql*` compilers and statements, the dialect driver registers its own. Your registration comes last, so it wins.
- `DeleteQueryBuilder.toDB()` resolves `DeleteQueryCompiler` from that container, so every delete builder on the connection compiles through your class.
- The check runs at compile time, before anything is sent, also inside a transaction.
- `SqlDeleteQueryCompiler` mixes the `WHERE` rendering in, so `this.where(this._builder)` gives the same text and bindings `compile()` writes.
- Model deletes are already guarded without this recipe: `Model.destroy()` without a key calls `requireWhere()` and throws `OrmException` at execution until you add a `where()`. The compiler guard adds the same safety to `driver.del()`.

Details: [Extending an existing dialect](../08-extending-an-existing-dialect.md), [Query compilers](../02-query-compilers.md).

## Variations

- **One query only.** Call `requireWhere()` on the builder before its conditions. Execution then throws `OrmException` unless a `where()` follows; conditions a query middleware added earlier (a tenant filter) do not count.

  ```ts sample
  import { OrmDriver } from '@spinajs/orm';

  export async function forgetDevices(driver: OrmDriver, userId: number | undefined): Promise<void> {
    const query = driver.del().from('known_devices').requireWhere();

    if (userId !== undefined) {
      query.where('UserId', userId);
    }

    // with no user id this throws instead of deleting every device
    await query;
  }
  ```

- **Every connection of a dialect.** Register the subclass under the stock string before the `Orm` boots: `DI.register(GuardedSqliteDriver).as('orm-driver-sqlite')`.
- **Another dialect.** Subclass `MySqlOrmDriver` or `PostgresOrmDriver` the same way; both take `SqlDeleteQueryCompiler` from the shared layer.
- **Another clause.** The steps are the same for any compiler or statement token: `LimitQueryCompiler` ([a maximum page size](../02-query-compilers.md#refuse-a-page-of-more-than-1000-rows)), `InStatement` ([case-insensitive `whereIn()`](../08-extending-an-existing-dialect.md#match-e-mail-addresses-case-insensitively-in-wherein-on-every-sqlite-connection)), `DateWrapper` ([`CAST(... AS DATE)` on SQL Server](../03-statements.md#services-and-extension-points)).

## Pitfalls

- **Registered before `super.resolve()`.** The stock registration made afterwards overwrites yours, and nothing is guarded.
- **Registered in the root container.** `DI.register(GuardedDeleteQueryCompiler).as(DeleteQueryCompiler)` has no effect: every SQL driver registers `DeleteQueryCompiler` in its own container, which answers first.
- **MSSQL has its own delete compiler**, `MsSqlDeleteQueryCompiler`, and it is not exported. Extending `SqlDeleteQueryCompiler` in an `MsSqlOrmDriver` subclass would replace the MSSQL spelling with the shared one.
- **A middleware condition counts.** The compiler sees every statement, also one a query middleware added (a tenant filter), so a delete narrowed only by such a filter passes. Use `requireWhere()` where the caller must name the rows.
- **Code that empties a table on purpose** with `del()` now fails on that connection until it says `.where(true)`. Run the test suite against the guarded driver before you switch production to it. `driver.truncate()` compiles through `TruncateTableQueryCompiler` and is not affected.

## See also

- [Extending an existing dialect](../08-extending-an-existing-dialect.md)
- [Query compilers](../02-query-compilers.md#services-and-extension-points)
- [Check the SQL a query compiles to](01-check-the-sql-a-query-compiles-to.md)
- [Add a WHERE condition the builder does not have](03-add-a-where-condition-the-builder-does-not-have.md)
