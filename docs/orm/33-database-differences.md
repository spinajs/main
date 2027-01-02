# Differences between databases

The same query can return other rows, or another order, on another database. The ORM sends your comparison and your sort to the database and leaves its rules as they are. This page lists where the drivers differ and how to get one result on all of them.

Read it when you support more than one database, or when your tests run on SQLite or PGlite and production does not.

## At a glance

| Query | PostgreSQL | PGlite | SQLite | MySQL | SQL Server |
| --- | --- | --- | --- | --- | --- |
| `orderBy('Age')`, rows where `Age` is `NULL` | last | last | first | first | first |
| `orderByDescending('Age')`, the same rows | first | first | last | last | last |
| `where('Name', 'ANN')` finds `Ann` | no | no | no | yes | yes |
| `where('Name', 'like', 'a%')` finds `Ann` | no | no | yes | yes | yes |
| `where('Name', 'like', 'é%')` finds `Émile` | no | no | no | yes | yes |
| `where('Name', 'like', 'E%')` finds `Émile` | no | no | no | yes | no |
| `whereStartsWith('Name', 'a')` finds `Ann` | no | no | no | yes | yes |
| `where(Wrapper.Lower('Name'), 'like', LikeLiteral.contains('ann'))` finds `Ann` | yes | yes | yes | yes | yes |
| `where(Wrapper.Lower('Name'), 'like', LikeLiteral.contains('émile'))` finds `Émile` | yes | yes | no | yes | yes |
| `orderBy('Name')` | `Ann, bob, Cid` | `Ann, Cid, bob` | `Ann, Cid, bob` | `Ann, bob, Cid` | `Ann, bob, Cid` |

For text, MySQL, SQL Server and the sort order of PostgreSQL follow the collation of the column. The table shows the usual defaults: `utf8mb4_0900_ai_ci` on MySQL 8.4, `SQL_Latin1_General_CP1_CI_AS` on SQL Server 2022, `en_US.utf8` in the `postgres` Docker image. A column or database with another collation answers by its own rules.

> [!WARNING]
> PGlite sorts text by code point, and many PostgreSQL servers do not. A test on PGlite can pass with an order that production does not return.

## Sort rows without a value last

Sort by "is it missing" first, then by the column. The order is the same on every driver, in both directions:

```ts sample
import { Connection, IdentifierQuoter, Model, ModelBase, OrmDriver, Primary, RawQuery } from '@spinajs/orm';

@Connection('default')
@Model('users')
export class User extends ModelBase<User> {
  @Primary()
  public Id: number;

  public Name: string;

  public Age: number | null;
}

export function youngestFirst(driver: OrmDriver) {
  const quoter = driver.Container.resolve(IdentifierQuoter);

  return User.query()
    .select('*')
    .select(RawQuery.create(`CASE WHEN ${quoter.quote('Age')} IS NULL THEN 1 ELSE 0 END AS ${quoter.quote('AgeMissing')}`))
    .orderable('AgeMissing')
    .orderBy('AgeMissing')
    .orderBy('Age')
    .orderBy('Id');
}
```

- `orderable('AgeMissing')` keeps the check of the other sort columns on; see [Sorting, grouping and limits](05-query-builder.md#sorting-grouping-and-limits).
- To put these rows first, use `orderByDescending('AgeMissing')`.
- The database computes the expression for every row, so an index on `Age` does not give this order. On a large table filter with `whereNotNull('Age')`, or declare the column `notNull()` with a default.
- [`paginate()`](21-keyset-pagination.md) refuses nullable order columns, so its pages do not depend on where `NULL` sorts.

## Compare and sort text the same way everywhere

Declare the column [`exact()`](09-schema-builder.md#exact-columns) in its migration. Then `Ann` and `ANN` are different values, and the order is by code point (`Ann, Cid, bob`):

```ts
table.string('Name', 64).notNull().exact();
```

| On an `exact()` column | Result |
| --- | --- |
| `where('Name', value)`, `UNIQUE` | Case and accents count on every driver. MySQL and SQL Server still ignore trailing spaces. |
| `whereStartsWith('Name', prefix)` | Case and accents count on every driver. |
| `orderBy('Name')` | The same order on every driver. |
| `where('Name', 'like', pattern)` | Case and accents count, except on SQLite: its `LIKE` always ignores the case of `a` to `z`. |

When you cannot change the column, `whereExactly('Name', value)` compares byte for byte, trailing spaces included. See [Filtering](28-filtering.md).

## Search text regardless of case and accents

Do not rely on a collation that ignores case: PostgreSQL has none by default, and SQLite ignores only the case of `a` to `z`.

When only the case may differ, lower-case both sides:

```ts
Customer.where(Wrapper.Lower('Name'), 'like', LikeLiteral.contains(term.toLowerCase()));
```

This finds `Ann` for `ann` on every driver. It does not ignore accents, and on SQLite `É` stays different from `é`, because its `LOWER()` changes only `A` to `Z`.

To ignore accents too, store a second, folded copy of the text and search that one with a folded term:

```ts sample
import { BeforeInsert, BeforeUpdate, Connection, LikeLiteral, Model, ModelBase, Primary } from '@spinajs/orm';

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

@Connection('default')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Name: string;

  public NameSearch: string;

  @BeforeInsert()
  @BeforeUpdate()
  public foldName(): void {
    this.NameSearch = fold(this.Name);
  }
}

export function findCustomers(term: string) {
  return Customer.where('NameSearch', 'like', LikeLiteral.contains(fold(term)));
}
```

- Declare `NameSearch` `exact()` too, so that every driver compares the folded text the same way.
- An update that writes rows without loading them, such as `Customer.update({ Name }).where(...)`, does not run [`beforeUpdate`](26-model-hooks.md): set `NameSearch` in it as well.
- `fold()` removes accents that Unicode stores as separate marks. A letter such as `ł` has none and stays `ł`.

## Related

- [Filtering](28-filtering.md): every condition, and what `LikeLiteral` escapes.
- [Schema builder](09-schema-builder.md#exact-columns): the collation `exact()` declares on each driver.
- [SQLite query dialect](../orm-sqlite/06-query-dialect.md#sort-clause-custom-implementation): put `NULL` last in every sort of a SQLite connection.
- [SQLite schema and DDL](../orm-sqlite/04-schema-and-ddl.md#datetimes-that-raw-sql-wrote): why datetimes that raw SQL wrote compare as text.
