# `@spinajs/orm-sql`

The SQL layer the dialect drivers share. It has `SqlDriver`, the base class of a SQL driver, and the compilers, statements and quoting that turn the builders of `@spinajs/orm` into SQL. Use it directly when you write a driver or change how one writes SQL.

## Install

```sh
npm install @spinajs/orm-sql
```

It comes with the driver package. Install it yourself when your code imports from it, as the sample below does. The sample also needs `@spinajs/orm-mysql`.

## Features

### SQL layer

| Feature | What it does |
| --- | --- |
| [`SqlDriver`](01-sql-driver.md) | Extend the base driver: it compiles, logs, times and sends each builder |
| [Query compilers](02-query-compilers.md) | See the SQL each builder becomes, and write a compiler of your own |
| [Statements](03-statements.md) | Change one piece of SQL, such as a `WHERE` condition or a join, or add your own |
| [Identifier and literal quoting](04-identifier-and-literal-quoting.md) | Quote names and escape values the way your database needs |
| [Value converters and default values](05-value-converters-and-defaults.md) | Change how dates, times, booleans, sets and column defaults are stored |
| [View compiler hooks](06-view-compiler-hooks.md) | Override one clause of `CREATE VIEW` in your driver |

### Writing a dialect

| Feature | What it does |
| --- | --- |
| [Adding a new SQL dialect](07-adding-a-sql-dialect.md) | Write a driver package for another database, from an empty class to a connection |
| [Extending an existing dialect](08-extending-an-existing-dialect.md) | Subclass a shipped driver, swap a compiler or statement, use it on one connection |
| [Injecting your own builders](09-injecting-your-own-builders.md) | Write a subclass of a query builder and have drivers and models use it |
| [Recipes](recipes/README.md) | Step-by-step guides, from checking the SQL of a query to adding a condition of your own |

## Quick start

Swap one compiler for one connection. This one refuses a page of more than 1000 rows before anything is sent.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { ICompilerOutput, LimitQueryCompiler } from '@spinajs/orm';
import { SqlLimitQueryCompiler } from '@spinajs/orm-sql';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';

@NewInstance()
export class CappedLimitCompiler extends SqlLimitQueryCompiler {
  public compile(): ICompilerOutput {
    const { limit } = this._builder.getLimits();
    if ((limit ?? 0) > 1000) {
      throw new InvalidArgument(`a page of ${limit} rows is too large, the maximum is 1000`);
    }

    return super.compile();
  }
}

@Injectable('orm-driver-mysql-capped')
@NewInstance()
export class CappedMySqlDriver extends MySqlOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(CappedLimitCompiler).as(LimitQueryCompiler);
  }
}
```

Then set `Driver: 'orm-driver-mysql-capped'` on the connection in `db.Connections`.

## Not in this package

It connects to no database: a driver package does. Models, relations and migrations are in [`@spinajs/orm`](../orm/README.md).

## Related packages

- [`@spinajs/orm`](../orm/README.md): models, builders and the abstract tokens this package implements; see [Architecture](../orm/12-architecture.md) for the query path end to end.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md), [`@spinajs/orm-mysql`](../orm-mysql/README.md), [`@spinajs/orm-mssql`](../orm-mssql/README.md), [`@spinajs/orm-postgres`](../orm-postgres/README.md), [`@spinajs/orm-pglite`](../orm-pglite/README.md): dialect drivers built on `SqlDriver`.
- `@spinajs/di`: the container every token here is registered in.
