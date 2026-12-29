# Add a WHERE condition the builder does not have

The builder ships `whereStartsWith()` but no suffix search, and a `where('Email', 'like', '%' + domain)` leaves `%` and `_` in the input as wildcards. This recipe adds `whereEndsWith()` to every select builder as a statement of its own: the value is escaped and bound, the column is quoted by each connection's dialect, and a dialect can register its own spelling.

## When to use

- A condition you write often needs SQL the builder methods cannot express safely, such as a `LIKE` pattern built from user input.
- The SQL differs per database and each driver should render it its own way.

If the condition can be written with the existing builder methods, a [query scope or extension](../../orm/recipes/07-reuse-query-conditions.md) that calls them is enough. A new statement is for SQL the builder cannot produce.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-sql`, `@spinajs/di`, a dialect driver
- An app that boots the `Orm`: query extensions are installed when it resolves

## Steps

1. Declare an abstract statement token. Builder code resolves the token; each connection's container decides which class answers it.
2. Implement it once for all SQL dialects: quote the column with `_columnWrap()` and the injected `IdentifierQuoter`, escape the value with `escapeLikeValue()`, and bind it as `?`.
3. Give the class a `clone()` that copies the quoter. The ORM clones queries for relation loads, counts and stream pages, and a clone is built with `new`, so property injection does not run on it.
4. Register the class for the token in the root container. Driver containers fall back to it, and the injected quoter comes from the connection that resolves it.
5. Add the builder method with a `SelectQueryExtension`, and declare it on `ISelectQueryBuilder` so model statics type-check.

```ts sample
import { Autoinject, DI, Injectable, NewInstance } from '@spinajs/di';
import {
  Connection,
  escapeLikeValue,
  IdentifierQuoter,
  IQueryStatement,
  IQueryStatementResult,
  LIKE_ESCAPE_CHARACTER,
  Model,
  ModelBase,
  Primary,
  QueryExtension,
  QueryStatement,
  SelectQueryBuilder,
  SelectQueryExtension,
} from '@spinajs/orm';
import { _columnWrap } from '@spinajs/orm-sql';

declare module '@spinajs/orm' {
  interface ISelectQueryBuilder<T> {
    /** Rows whose `column` ends with `suffix`, compared literally. */
    whereEndsWith(column: string, suffix: string): this;
  }
}

@NewInstance()
export abstract class EndsWithStatement extends QueryStatement {
  constructor(
    protected _column: string,
    protected _suffix: string,
    tableAlias: string | undefined,
  ) {
    super(tableAlias);
  }
}

@NewInstance()
export class SqlEndsWithStatement extends EndsWithStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public build(): IQueryStatementResult {
    return {
      Statements: [`${_columnWrap(this.Quoter, this._column, this._tableAlias)} LIKE ? ESCAPE '${LIKE_ESCAPE_CHARACTER}'`],
      Bindings: [`%${escapeLikeValue(this._suffix)}`],
    };
  }

  public clone(): IQueryStatement {
    const copy = new SqlEndsWithStatement(this._column, this._suffix, this._tableAlias);
    copy.Quoter = this.Quoter;
    return copy;
  }
}

DI.register(SqlEndsWithStatement).as(EndsWithStatement);

function whereEndsWith(this: SelectQueryBuilder, column: string, suffix: string) {
  this.Statements.push(this.Container.resolve(EndsWithStatement, [column, suffix, this.TableAlias]));
  return this;
}

@Injectable(SelectQueryExtension)
export class EndsWithExtension extends SelectQueryExtension {
  public readonly name = 'app.where-ends-with';
  public readonly methods: QueryExtension['methods'] = { whereEndsWith };
}

@Connection('default')
@Model('users')
export class User extends ModelBase<User> {
  @Primary()
  public Id: number;

  public Email: string;

  public Active: boolean;
}

export async function activeUsersOfDomain(domain: string): Promise<User[]> {
  // MySQL: SELECT * FROM `users` WHERE `Active` = ? AND `Email` LIKE ? ESCAPE '~'
  // for 'acme_eu.com' the pattern bound is '%@acme~_eu.com'
  return await User.where('Active', true).whereEndsWith('Email', `@${domain}`);
}
```

Load the module at startup, before the `Orm` resolves, so the registration and the extension exist when it boots.

## How it works

- `whereEndsWith()` resolves `EndsWithStatement` from the builder's container, which is the connection's driver container. It has no registration of its own for the token, so the root one answers, and the new statement's `IdentifierQuoter` is the connection's: backticks on MySQL and SQLite, double quotes on PostgreSQL, brackets on MSSQL.
- The statement goes into the builder's `Statements` with the `AND` connector, the default of every `QueryStatement`. At compile time the `WHERE` compiler calls `build()` and joins the result with the other conditions.
- The table alias is passed in when the statement is created and re-stamped by `setAlias()`, the way the shipped `SqlStartsWithStatement` works, so the column is prefixed when the query has an alias (a join, a relation load).
- `escapeLikeValue()` escapes `~`, `%` and `_` with the `~` escape character, so `acme_eu.com` matches only that text.

Details: [Statements](../03-statements.md), [Scopes and builder extensions](../../orm/16-scopes-and-builder-extensions.md).

## Variations

- **An OR form.** Set the connector on the statement before you push it: `statement.Boolean = WhereBoolean.OR`, and add `orWhereEndsWith()` to the extension's `methods`.
- **A dialect of its own.** Register a subclass for the same token in a driver subclass, after `super.resolve()`, as in [Extending an existing dialect](../08-extending-an-existing-dialect.md). On MSSQL, `LIKE` also reads `[` as a wildcard: the shipped `MsSqlStartsWithStatement` escapes it, and an MSSQL `EndsWithStatement` should too.
- **A builder subclass instead.** When the method needs state kept on the builder, register a `SelectQueryBuilder` subclass. See [Injecting your own builders](../09-injecting-your-own-builders.md).

## Pitfalls

- **No `clone()`, or a `clone()` without the quoter.** The cloned query throws on its first compile, which happens on relation loads and pagination counts rather than in a simple test.
- **Select builders only.** The extension adds the method to `SelectQueryBuilder`. It is missing inside nested `where(function () { ... })` groups, which are plain `WhereBuilder`s, and on update and delete builders unless you also register an `UpdateQueryExtension` or `DeleteQueryExtension`.
- **No column check.** The core `where()` refuses a column the model does not have; this statement writes whatever name it gets. Pass column names from code, never from request input.
- **Case sensitivity is the database's.** `LIKE` ignores case under MySQL's default collations and for ASCII on SQLite, and respects it on PostgreSQL.
- **A name the builder already has** fails `Orm.resolve()` with `ExtensionMethodCollision`.

## See also

- [Statements](../03-statements.md)
- [Identifier and literal quoting](../04-identifier-and-literal-quoting.md)
- [Reuse query conditions with scopes and extensions](../../orm/recipes/07-reuse-query-conditions.md)
- [Check the SQL a query compiles to](01-check-the-sql-a-query-compiles-to.md)
