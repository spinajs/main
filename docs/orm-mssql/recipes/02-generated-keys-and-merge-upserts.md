# Get generated keys and upsert with MERGE

SQL Server has no `RETURNING`. The driver reads the key of a one-row model insert from `OUTPUT inserted.<key>`, turns an upsert into a `MERGE`, and maps duplicate and constraint errors to the same classes as every other driver. This recipe creates a row and reads its key, gets the keys of a batch, upserts by a unique column, and skips duplicates.

## When to use

- You create a row and need its `IDENTITY`, `NEWID()` or sequence key, eg. to insert child rows next.
- A row is identified by a unique column (an email, a code) and should be created or updated in one statement.
- You port code from another driver that inserts a batch and reads the ids back.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-mssql`, `@spinajs/di`
- A connection set up as in [Connect to SQL Server](01-connect-to-sql-server.md).
- A table with a generated key and a `UNIQUE` constraint, created by a migration, eg. `subscribers (Id INT IDENTITY(1,1) PRIMARY KEY, Email VARCHAR(255) UNIQUE, Name NVARCHAR(100))`. See [Write migrations for SQL Server](03-write-migrations-for-sql-server.md).

## Steps

1. Declare the model with a plain `@Primary()` key. Its default generation, `auto`, leaves the key to the database.
2. Insert one model with `insert()`. The batch outputs the key of the row and the model gets it.
3. For several rows whose keys you need, insert them one at a time inside one transaction. A multi-row insert reports no keys on SQL Server (see [How it works](#how-it-works)).
4. Upsert one model with `insert(InsertBehaviour.InsertOrUpdate)`. The driver sends a `MERGE` on the one unique constraint of the table, here `Email`; the model gets the key of the row it inserted or updated.
5. Catch `UniqueViolation` where a duplicate is an expected outcome.

```ts sample
import { Connection, InsertBehaviour, Model, ModelBase, Primary, UniqueViolation } from '@spinajs/orm';
import '@spinajs/orm-mssql';

@Connection('shop')
@Model('subscribers')
export class Subscriber extends ModelBase<Subscriber> {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string;
}

export async function addSubscriber(email: string, name: string): Promise<number> {
  const subscriber = new Subscriber({ Email: email, Name: name });
  await subscriber.insert();

  return subscriber.Id;
}

export async function importSubscribers(rows: Array<{ Email: string; Name: string }>): Promise<number[]> {
  return await Subscriber.transaction(async () => {
    const ids: number[] = [];

    for (const row of rows) {
      const subscriber = new Subscriber(row);
      await subscriber.insert();
      ids.push(subscriber.Id);
    }

    return ids;
  });
}

export async function subscribe(email: string, name: string): Promise<number> {
  const subscriber = new Subscriber({ Email: email, Name: name });

  // MERGE ... ON (target.[Email] = source.[Email]): a known email updates Name
  await subscriber.insert(InsertBehaviour.InsertOrUpdate);

  return subscriber.Id;
}

export async function register(email: string, name: string): Promise<'created' | 'taken'> {
  try {
    await new Subscriber({ Email: email, Name: name }).insert();
    return 'created';
  } catch (err) {
    if (err instanceof UniqueViolation) {
      return 'taken';
    }
    throw err;
  }
}
```

6. Without a model, use the query builder. `onDuplicate(columns)` names the columns the `MERGE` matches on; a `RawQuery` in `update()` is written into `UPDATE SET` as is. `orIgnore()` skips a duplicate and reports `RowsAffected: 0`.

```ts sample
import { DI } from '@spinajs/di';
import { Orm, RawQuery } from '@spinajs/orm';
import '@spinajs/orm-mssql';

export async function countDownload(fileId: number, day: string): Promise<void> {
  const shop = DI.get(Orm)!.Connections.get('shop')!;

  await shop
    .insert()
    .into('download_counts')
    .values({ FileId: fileId, Day: day, Count: 1 })
    .onDuplicate(['FileId', 'Day'])
    .update([RawQuery.create('[Count] = [Count] + 1')]);
}

export async function rememberDevice(userId: number, fingerprint: string): Promise<boolean> {
  const shop = DI.get(Orm)!.Connections.get('shop')!;

  const result = await shop.insert().into('known_devices').values({ UserId: userId, Fingerprint: fingerprint }).orIgnore();

  return result.RowsAffected === 1;
}
```

## How it works

- **One row of a model.** `MsSqlInsertQueryCompiler` sends one batch: the `INSERT` (or `MERGE`) writes the key columns with `OUTPUT inserted.[Id] INTO @spinajs_keys`, then the batch selects them and its own row count. `MsSqlServerResponseMapper.insertedKeys()` gives that key to the model. The key may come from `IDENTITY`, a `NEWID()` / `NEWSEQUENTIALID()` default or a `NEXT VALUE FOR` sequence default.
- **Several rows.** A multi-row insert compiles without `OUTPUT` and reports no keys, by design: SQL Server does not promise the `OUTPUT` rows of a multi-row `INSERT ... VALUES` in `VALUES` order, so the driver cannot pair keys with models. The rows are written; the models keep an empty key. `LastInsertId` of the builder result is the last identity of the batch.
- **Upsert.** `InsertOrUpdate` (or `onDuplicate()`) compiles to `MERGE INTO <table> WITH (HOLDLOCK) AS target USING (SELECT ? AS [Email]) AS source ON (...) WHEN MATCHED THEN UPDATE SET ... WHEN NOT MATCHED THEN INSERT ...`. A new model matches on its one unique constraint, here `Email`; [Which row an upsert matches](../04-inserts-and-upserts.md#which-row-an-upsert-matches) has the other cases. `HOLDLOCK` keeps two concurrent upserts of the same email from both inserting.
- **Ignore.** `orIgnore()` wraps the insert in `BEGIN TRY ... END TRY BEGIN CATCH ... END CATCH` and swallows only errors 2627 and 2601 (duplicate key) raised by the insert itself.
- **Errors** are mapped from the SQL Server error number:

| SQL Server error | Thrown |
| --- | --- |
| `2627` unique or primary key constraint, `2601` unique index | `UniqueViolation`, with `table` and `constraint` |
| `515` NULL into a `NOT NULL` column | `ConstraintViolation`, `kind: 'not_null'`, `columns` |
| `547` constraint conflict | `ConstraintViolation`, `kind: 'check'`, `'foreign_key'` or `'other'`, `constraint` |
| `220`, `232`, `241`, `242`, `244`, `245`, `248`, `2628`, `8114`, `8115`, `8152` (conversion, overflow, truncation) | `DataException` |
| anything else | `OrmException` |

The full rules, including the cases where a one-row key stays unknown, are in [Inserts and upserts](../04-inserts-and-upserts.md#inserted-keys).

## Variations

- **Skip a duplicate in a model insert.** `Subscriber.insert(new Subscriber(row), InsertBehaviour.InsertOrIgnore)`; a skipped row keeps an empty key.
- **Insert only, never update.** `update([])` (or `InsertOrUpdate` on a model with only key columns) compiles a `MERGE` without `WHEN MATCHED`: a matching row stays as it is.
- **Thousands of rows without their keys.** `Subscriber.insert(subscribers)` sends one statement per 1000 rows or 2000 parameters (`MaxInsertRows`, `MaxBindings`), all in one transaction. Read the keys back afterwards by a unique column when you need some of them.
- **Composite and character keys.** A key of several columns comes back whole; `uniqueidentifier`, `char`, `varchar`, `nchar` and `nvarchar` keys come back as strings.

## Pitfalls

- **`Subscriber.insert([...])` leaves every `Id` empty.** Use the per-row loop above when the next step needs the ids.
- **An upsert takes one row.** Several rows with `onDuplicate()` or `InsertOrUpdate` throw `NotSupported` before anything is sent. Upsert row by row inside one `transaction()`; starting them together with `Promise.all` gains no time, they run one after another.
- **`orIgnore()` takes one row.** Several rows throw `OrmException`: a duplicate would refuse every row of the statement.
- **`InsertBehaviour.InsertOrReplace` and `orReplace()` throw** `OrmException('mssql insert or replace is not supported')`. Use `InsertOrUpdate`.
- **`returning()` throws** `NotSupported`. Let the model layer fill the key, or read `LastInsertId` of a one-row builder insert.
- **A table with an `INSTEAD OF` trigger** reports no key for its inserts: `OUTPUT` shows the row the trigger received, not the row it wrote.
- **A login without `SELECT` on the key column** gets the key only for a one-column `IDENTITY` key, through `SCOPE_IDENTITY()`.
- **Constraint names come from the message text.** On a server whose language is not English, `table`, `constraint` and `columns` stay empty; the error class is still right.

## See also

- [Inserts and upserts](../04-inserts-and-upserts.md)
- [Executing statements: Errors](../02-executing-statements.md#errors)
- [Model API: Insert](../../orm/03-model-api.md#insert)
- [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md)
- [MySQL: get generated keys without RETURNING](../../orm-mysql/recipes/03-generated-keys-and-upserts.md), for comparison
