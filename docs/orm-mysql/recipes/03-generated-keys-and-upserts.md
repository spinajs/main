# Get generated keys and upsert without RETURNING

MySQL has no `RETURNING`, so the driver reads the keys of inserted rows from `LAST_INSERT_ID()`. This recipe imports a batch of rows and gets every generated `Id` back, upserts a row by a unique column, counts with `ON DUPLICATE KEY UPDATE`, and handles duplicates with the same error classes as every other driver.

## When to use

- You insert many rows at once and need their `AUTO_INCREMENT` ids, eg. to insert child rows next.
- A row is identified by a unique column (an email, a code) and should be created or updated in one statement.
- You port code from PostgreSQL that calls `returning()`.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-mysql`, `@spinajs/di`
- A connection set up as in [Connect to MySQL or MariaDB](01-connect-to-mysql.md).
- A table with an `AUTO_INCREMENT` primary key and a unique index, created by a migration, eg. `subscribers (Id INT AUTO_INCREMENT PRIMARY KEY, Email VARCHAR(255) UNIQUE, Name VARCHAR(100))`. See [Migrations](../../orm/10-migrations.md).

## Steps

1. Declare the model with a plain `@Primary()` key. Its default generation, `auto`, leaves the key to the database.
2. Insert a batch with the static `Model.insert([...])` and leave every key empty. The driver sends one `INSERT ... VALUES (...), (...)` and writes the ids back onto the models.
3. Upsert one model with `insert(InsertBehaviour.InsertOrUpdate)`. A row that already has the email is updated, and the model gets that row's `Id`.
4. Catch `UniqueViolation` where a duplicate is an expected outcome.

```ts sample
import { Connection, InsertBehaviour, Model, ModelBase, Primary, UniqueViolation } from '@spinajs/orm';
import '@spinajs/orm-mysql';

@Connection('shop')
@Model('subscribers')
export class Subscriber extends ModelBase<Subscriber> {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string;
}

export async function importSubscribers(rows: Array<{ Email: string; Name: string }>): Promise<number[]> {
  const subscribers = rows.map((row) => new Subscriber(row));

  // ids are LAST_INSERT_ID() + k * auto_increment_increment
  await Subscriber.insert(subscribers);

  return subscribers.map((s) => s.Id);
}

export async function subscribe(email: string, name: string): Promise<number> {
  const subscriber = new Subscriber({ Email: email, Name: name });

  // a known email updates the existing row, and its Id comes back through LAST_INSERT_ID(`Id`)
  await subscriber.insert(InsertBehaviour.InsertOrUpdate);

  return subscriber.Id;
}

export async function register(email: string, name: string): Promise<'created' | 'taken'> {
  try {
    await Subscriber.insert(new Subscriber({ Email: email, Name: name }));
    return 'created';
  } catch (err) {
    if (err instanceof UniqueViolation) {
      return 'taken';
    }
    throw err;
  }
}
```

5. Without a model, use the query builder. The response carries `RowsAffected` and `LastInsertId`; for `ON DUPLICATE KEY UPDATE`, MySQL counts a new row as `1` and an updated one as `2`.

```ts sample
import { DI } from '@spinajs/di';
import { OrmDriver, RawQuery } from '@spinajs/orm';
import '@spinajs/orm-mysql';

export async function countDownload(fileId: number, day: string): Promise<'first' | 'repeat'> {
  const shop = DI.resolve<OrmDriver>('OrmConnection', ['shop'])!;

  const result = await shop
    .insert()
    .into('downloads')
    .values({ FileId: fileId, Day: day, Count: 1 })
    .onDuplicate()
    .update([RawQuery.create('`Count` = `Count` + 1')]);

  return result.RowsAffected === 1 ? 'first' : 'repeat';
}

export async function rememberDevice(userId: number, fingerprint: string): Promise<boolean> {
  const shop = DI.resolve<OrmDriver>('OrmConnection', ['shop'])!;

  // INSERT IGNORE: a duplicate is skipped with a warning instead of an error
  const result = await shop.insert().into('known_devices').values({ UserId: userId, Fingerprint: fingerprint }).orIgnore();

  return result.RowsAffected === 1;
}
```

## How it works

- `executeOnDb()` resolves an insert with `{ RowsAffected, LastInsertId, Returning: [], AutoIncrementStep }` from `mysql2`'s OK packet. `MysqlServerResponseMapper.insertedKeys()` turns it into keys for the model layer.
- **One row** gets `insertId` when the packet proves the statement wrote it: an `INSERT`, a successful `INSERT IGNORE`, a `REPLACE`, or an upsert. For a model with a single `AUTO_INCREMENT` key the upsert clause starts with `` `Id` = LAST_INSERT_ID(`Id`) ``, so even an upsert that changed nothing reports the row's key.
- **Several rows** of one plain `INSERT ... VALUES` get one block of ids from InnoDB. Row `k` gets `insertId + k * auto_increment_increment`; the driver learns each pooled connection's step from the server's session tracker, so Galera and multi-primary steps above 1 are handled.
- `MySqlInsertQueryCompiler` writes `orIgnore()` as `INSERT IGNORE`, `orReplace()` as `REPLACE INTO`, and `onDuplicate()` as `ON DUPLICATE KEY UPDATE`.
- With `whenSame('owner_id')` each column becomes `` `col` = IF(`owner_id` = VALUES(`owner_id`), VALUES(`col`), `col`) ``, after the `LAST_INSERT_ID()` assignment of the key. `owner_id` itself is never assigned: MySQL assigns left to right, so a later `IF` would read the new owner. A conflicting row of another owner keeps its values and still reports its key. See [Guarded upserts](../../orm/05-query-builder.md#guarded-upserts).
- Errors are mapped from the `mysql2` `errno`:

| MySQL error | Thrown |
| --- | --- |
| `1062` duplicate key | `UniqueViolation`, with `constraint` (and `table` on MySQL 8) |
| `1048`, `1364` NOT NULL | `ConstraintViolation`, `kind: 'not_null'`, `columns` |
| `1451`, `1452` foreign key | `ConstraintViolation`, `kind: 'foreign_key'`, `constraint` |
| `3819` check | `ConstraintViolation`, `kind: 'check'`, `constraint` |
| SQLSTATE class `22`, `1525` | `DataException` (a refused value) |
| anything else | `OrmException` |

The full rules, measured per statement kind, are in [Inserts and generated keys](../04-inserts-and-generated-keys.md).

## Variations

- **Skip duplicates in a model insert.** `Subscriber.insert(row, InsertBehaviour.InsertOrIgnore)` compiles `INSERT IGNORE`; a skipped row gets no key.
- **Replace the whole row.** `InsertBehaviour.InsertOrReplace` compiles `REPLACE INTO`, which deletes the old row and inserts a new one.
- **A different step per session.** Set `auto_increment_increment` with `SET SESSION` inside the transaction that inserts; outside one it lands on whichever pooled connection runs it. The reported keys follow the new step either way.

## Pitfalls

- **`returning()` throws** `NotSupported` on MySQL. Read `LastInsertId`, or let the model layer fill the key.
- **A batch where some rows carry a key** reports no keys at all. Let the database key every row, or insert the keyed row on its own.
- **A batch over the statement limits** (`MaxBindings` `65535` parameters, or `MaxInsertRows`) is split into several statements, and the rows get no keys. Insert smaller batches when you need the ids.
- **`Model.insert([...], behaviour)`** with any behaviour other than `InsertBehaviour.None` throws `OrmException`. Upsert models one at a time.
- **`ON DUPLICATE KEY UPDATE` fires on any unique key**, not only the one you meant: `onDuplicate(column)` ignores `column` on MySQL.
- **`REPLACE` fires delete triggers and cascades** foreign keys, because the old row is deleted.
- **`INSERT IGNORE` hides more than duplicates.** It turns other errors of the row into warnings too.
- **Non-English server messages** (`lc_messages`) keep the right error class but leave `constraint`, `table` and `columns` empty: they are read from the message text.

## See also

- [Inserts and generated keys](../04-inserts-and-generated-keys.md)
- [MySQL driver: Errors](../01-mysql-driver.md#errors)
- [Model API: Insert](../../orm/03-model-api.md#insert)
- [Query builder: Insert, update and delete](../../orm/05-query-builder.md#insert-update-and-delete)
