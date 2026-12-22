# Write capture

The write capture hands the rows an insert, update or delete reaches, as they were before and after the statement, to every `WriteObserver` that asks for them. It is the plumbing under row history (`@spinajs/orm-history`) and the authz column changelog. The capture stores nothing and knows no actor: what to do with the rows is the observer's business.

Without a registered observer that is interested in a statement, the capture adds nothing to it: no read, no transaction. A write that goes past its model (a builder without a model, a truncate, or a model builder pointed at another table with `into()`, `in()` or `from()`) is never handed to an observer and never read. The one exception is a table listed in `db.WriteCapture.Required`: a write of it that no observer takes, or that goes past its model, is refused ([Tables that must be observed](#tables-that-must-be-observed)).

## An observer

An observer is a class registered under `WriteObserver`. `interest()` is asked synchronously for every insert, update and delete of a model ([only for some](#an-observer-for-some-writes) when the observer is registered with `when`), with a `WriteStatement`: the write's `kind` (`insert`, `update`, `delete`), its builder as `query` and its `model`. `kind` narrows `query` to `InsertQueryBuilder`, `UpdateQueryBuilder` or `DeleteQueryBuilder`, so an observer reads `query.Value` of an update without `instanceof` or a cast. It answers `undefined` for a statement it does not care about, or the columns it wants and whether it needs a transaction. `observe()` gets the rows after the statement ran.

```ts sample
import { Injectable } from '@spinajs/di';
import { ModelBase, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, WriteStatement } from '@spinajs/orm';

class Invoice extends ModelBase {}

@Injectable(WriteObserver)
export class InvoiceStatusLog extends WriteObserver {
  interest(statement: WriteStatement): CaptureInterest | undefined {
    if (statement.model !== Invoice) return undefined;
    // An update that leaves the status alone cannot change it.
    if (statement.kind === 'update' && !('status' in (statement.query.Value ?? {}))) return undefined;
    return { columns: ['status'], transactional: true };
  }

  async observe(write: CapturedWrite): Promise<void> {
    for (const row of write.rows) {
      if (row.before?.status !== row.after?.status) {
        console.log(`${write.kind} invoice ${row.id}: ${String(row.before?.status)} -> ${String(row.after?.status)}`);
      }
    }
  }
}
```

`CapturedWrite` is the `WriteStatement` plus the driver the statement ran on (inside its transaction when one is open) and `rows`: one `RowChange` per row the statement reached, unchanged rows included. A `RowChange` has the primary key as text (`id`), `before` (undefined when the row did not exist) and `after` (undefined when the row is gone), each projected to the columns the observer asked for plus the primary key. `columns: '*'` reads the whole row.

A primary key value that is a string, a safe integer or a bigint is its own key text. A value that has none (bytes, a date, a boolean) is named through the key column's converter when it has one and the converter reads it as a string, safe integer or bigint that its `toDB()` turns back into exactly the same value: a `@Uuid()` key's 16 bytes are named by the dashed uuid (`00000000-0000-4000-8000-0000000000a1`), the text the model and authz-orm use for it. The capture then binds that text back through the converter, so its reads and the confinement of an update or delete match the row's bytes. A converter that throws, or whose text converts back to other bytes (it is not injective), names nothing, and a number is never named through a converter (outside the safe range it may already be rounded). A row whose primary key value has no key text this way (bytes without such a converter, a date, a number that is not a safe integer) cannot be given an `id`, so it is not in `rows`. `keylessRows` counts such rows, once per statement: those the key select of an update or delete finds, those an insert supplies or the driver reports, and those the reads of an upsert find. It is `0` when every row has a key with text, and when `unknownKeys` is true (an insert whose keys the driver did not report, or an upsert whose rows cannot be found, see below). An observer that must see every row refuses a write with `keylessRows > 0` or records that rows are missing.

The optional `prepare(statement)` gets the same `WriteStatement` and runs before any capture read, inside the transaction; throwing from it aborts the statement. Throwing from `observe()` rejects the write and rolls it back inside a transaction; without one the statement has already committed (see [Concurrent writers](#concurrent-writers)).

The optional `keepsHistory` member says that an observer keeps a durable history of the rows it takes; the row history observer of `@spinajs/orm-history` sets it to `true`. The capture does not read it: a package that must not let a write go unrecorded asks for an observer that has it, as `@spinajs/authz-orm` does under `authz.orm.requireHistory` ([Declaring access resources](../authz-orm/04-access-resources.md#writes-that-must-reach-the-history)). Such a package calls the observer's `interest()` itself, so an observer with `keepsHistory` may be asked more than once for one statement. The columns such an observer records are its interest's `columns` minus its optional `unrecorded`: the columns it reads but does not keep the values of (the row history observer names the ones `exclude` drops and the `@Hidden()` ones it masks), `[]` when it keeps them all. An observer with `keepsHistory` sets it: an interest without it makes no claim about which columns it records, and a package that refuses unrecorded writes counts it as recording none. The capture ignores `unrecorded`. Outside a transaction the capture asks the observers before any `beforeQueryExecution` hook runs, so a history registered in such a hook comes too late for that statement.

### An observer for some writes

An observer registered with a `when` condition is built and asked only for the statements the condition accepts. `when` gets the same `WriteStatement` `interest()` gets, before the observer is built:

```ts sample
import { Injectable } from '@spinajs/di';
import { ModelBase, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, WriteStatement } from '@spinajs/orm';

class Invoice extends ModelBase {}

@Injectable(WriteObserver, { when: (statement: WriteStatement) => statement.model === Invoice && statement.kind !== 'insert' })
export class InvoiceChanges extends WriteObserver {
  interest(): CaptureInterest {
    return { columns: '*', transactional: true };
  }

  async observe(write: CapturedWrite): Promise<void> {
    console.log(`${write.kind} of ${write.rows.length} invoice(s)`);
  }
}
```

- `when` says which statements an observer is for, by what the statement is (its `model`, its `kind`, a registry filled when the model is declared). `interest()` stays: it answers the columns and the transaction, and may still return `undefined` for what only the builder's values decide (`query.Value` of an update).
- Keep `when` pure and read only `model`, `kind` and such registries, never the values or conditions of `query`. It may run more than once for one statement and at different moments: outside a transaction before any query middleware, inside one after the middlewares ordered before the capture (tenancy at 80) changed the builder, and again when another package asks the observers itself.
- An observer registered through a factory or marked `@NewInstance()` is built again for each statement it is asked about.
- An observer without `when` is built for the first model write and asked about every one, as before.
- A statement whose observers' `when` all reject it is a statement no observer takes: no read, no transaction, and a write of a table in `db.WriteCapture.Required` is refused.
- A condition that throws fails the statement before anything is read.
- A package that asks the observers of a statement itself resolves `Array.ofType(WriteObserver).for(statement)`, so it asks the observers the capture asks; `@spinajs/authz-orm`'s history check does.

An observer is the port for reacting to the rows a write changed, whether it came from a model instance or from a statement such as `Model.update(data).where(...)`. To refuse or change such a statement, use a bulk hook ([Model hooks](26-model-hooks.md#bulk-hooks)) or a `QueryMiddleware`; a bulk hook's `afterBulk` gets no rows.

## What is read, and when

`WriteCaptureMiddleware` is a query middleware at order 91. It asks every observer once per statement and reads for all interested ones together: the columns are the union of what they asked for (`'*'` wins), so two observers on one statement never cost a second read. When any of them asks for a transaction and none is open on the connection, the before read, the statement, the after read and every `observe()` run in one.

It is registered for insert, update, delete and truncate builders (`forQueries({ methods: [...] })`), with and without a model, so it still refuses a write past the model (see [Tables that must be observed](#tables-that-must-be-observed)); the lists of selects, other schema builders and raw queries never hold it. `WriteCaptureConfinement`, which confines a captured statement to the keys it read ([Concurrent writers](#concurrent-writers)), is registered for updates and deletes only.

| Statement | Before the statement | After the statement |
| --- | --- | --- |
| update | one key select with the statement's where clauses (soft-deleted and archived rows included), then the rows by key | the same keys |
| delete | as for an update | the same keys; skipped when `RowsAffected` equals the number of keys |
| insert | nothing; for an upsert (`orIgnore`, `orReplace`, `onDuplicate`) the rows that hold a value it supplies for a conflict column | the keys the insert wrote; for an upsert the rows that hold its conflict values |

An upsert may conflict on other columns than the primary key: `onDuplicate()` without columns takes the model's unique columns (its primary key when none is unique), and `orReplace` and `orIgnore` conflict on any unique constraint. Its conflict columns are therefore the primary key, every single-column unique index of the table (read with `schema().tableIndexes()`, with the `Database` of the model's connection as the schema, and kept until the ORM reloads the table's columns, as after a migration of this process that touched it; a driver without the `tableIndexes` flag falls back to the model's `@Index` declarations). A unique index added any other way (raw DDL, another instance's migration, a DBA) is not seen until the next reload, and an upsert that conflicts through it until then changes a row the capture does not report and the column named in `onDuplicate(...)`. On PostgreSQL (PGlite included) and SQLite an `onDuplicate(column)` conflicts on that column alone (`ON CONFLICT (column)`; any other unique key fails the statement), so there the other unique indexes are not read. The rows that hold a value the upsert supplies for one of them are read before and again after the statement (after it also by the keys found before), so a row it updates is reported as an update with its before values, and a row a replace deletes is reported as gone next to the row it inserted. These reads count against `MaxRows`. When some row of the upsert supplies no value for any conflict column, its key comes from the driver as for a plain insert. An upsert of a table with a unique index over several columns or with an expression or prefix part (`lower(email)`, MySQL's `email(10)`), with an `onDuplicate(...)` target of several columns, or that supplies a conflict value with no key text (a date, a boolean, bytes) reaches the observers with `unknownKeys: true` and no rows: the rows it touched cannot be found column by column. A partial unique index is read as a plain one; the rows outside its condition reach the observers as unchanged rows.

The before and after reads are raw selects on the statement's own connection, so converters and select middlewares never touch the rows, and the values are what the driver returned. They name the table as the write does: qualified with its database (the `Database` of the model's connection, or the one the statement names with `.database()`) on MySQL, MSSQL and SQLite, unqualified on PostgreSQL. Keys are read in chunks of 500.

The key select runs on the connection that runs the write, in the write's database, as the before and after reads do: in a unit of work on a shared server (`SharedServer`) that is the save's connection, inside its transaction, so it sees and locks the rows that transaction wrote; a statement that names another database with `.database(x)` is keyed, read and confined in `x`. The key select runs through `CaptureReadScope`. By default it runs as it is; `@spinajs/authz-orm` registers a scope that runs it as `SYSTEM`, so row-level filters do not hide rows the write reaches. `captureReadScope()` returns the registered scope.

The helpers the middleware uses are exported for observers and tests: `writeTargetKeys(query, pk)`, `upsertKeys(query, pk)` and `insertedKeys(query, result, pk)`. `idText(value)` of `@spinajs/util` turns a key into the text `RowChange.id` holds when the value is its own key text (strings, safe integers and bigints; a key named through its converter, above, is not covered by it, and a row with no key text either way counts in `keylessRows` instead).

## Concurrent writers

Inside a transaction (the capture's own or the caller's) the key select and the before read of an update or delete are locking reads (`SELECT ... FOR UPDATE` on PostgreSQL and MySQL, the table hint `WITH (UPDLOCK, ROWLOCK)` on MSSQL; SQLite locks the whole database for a write). A locking read returns the latest committed row, also under MySQL `REPEATABLE READ`, where a plain select would return the transaction's older snapshot, so the before values are what the statement overwrites. The after read of an update, a delete and a plain insert is a locking read too: it reads the statement's own rows, which the statement already holds, so it waits for nothing, and on MySQL it opens no `REPEATABLE READ` snapshot before the observers run (a plain read there would hide from the rest of the transaction what other sessions commit afterwards, also after a lock wait). `supportsRowLocks(driver)` answers whether a connection can lock the rows a select reads, that is whether a select on it may call `forUpdate()` and `forShare()`. The locks have a price and leave gaps:

- The key select takes the row locks the statement would take, earlier and in its own scan order, and holds them until the commit. It can also lock rows the statement never touches (restrictions a middleware after order 91 adds, the `LIMIT` of a delete), and on MySQL the gap locks of its range. Two writers that lock the same rows in another order can deadlock here.
- The capture confines a captured update or delete to the rows its key select read: it groups the statement's where clauses and adds `AND <primary key> IN (<the keys read>)`; when the key select read no row the condition is `1 = 0` and the statement matches nothing. **A row another transaction commits into the statement's where after the key select is therefore no longer changed by the statement**: the statement acts as if it ran at the moment of its key select, as it does under PostgreSQL `REPEATABLE READ`. Before, under `READ COMMITTED`, the statement changed such a row and no observer saw it (no history, and authz-orm's ancestor table kept its old parent). Statements of models without an interested observer are sent as they were built. authz-orm's filtered `sync()` re-reads its own conditions after the write; a row that entered them after the key select is left by the confined delete, so the `sync()` is refused with AccessDenied and rolls back. The key list is added by the last before hook (order `Number.MAX_SAFE_INTEGER`); a query middleware ordered after it that rewrites or removes where clauses would undo the confinement. The key list is bound as one parameter where it is long (PostgreSQL `= ANY(?)`, SQLite `json_each(?)`, MSSQL `OPENJSON(?)`). MySQL binds each key (`IN (?, …)`, formatted by the client, no placeholder limit; measured with 70,000 keys). Above about 36,000 keys its range optimizer gives up (warning 3170) and the statement scans the primary key; a statement that reaches more rows whose key has no key text than the connection may bind values (`MaxBindings`) fails with `WriteCaptureLimitExceeded`.
- What the capture reports is then exactly what the statement changed on PostgreSQL, MySQL and SQLite at every isolation level: under `READ COMMITTED` a row that enters the where is left alone; inside a transaction a row the key select read cannot leave it, as the key select holds its lock (under PostgreSQL `REPEATABLE READ` and `SERIALIZABLE` the entering row is outside the statement's snapshot anyway, under MySQL `REPEATABLE READ` and `SERIALIZABLE` its writer waits for the key select's gap locks, and on SQLite one of the two writes fails with `SQLITE_BUSY`).
- MSSQL: the same holds. Inside a transaction its key select holds update locks on the rows it read until the commit (`WITH (UPDLOCK, ROWLOCK)`), so a row it read cannot stop matching before the statement runs, and a row that enters the where is left alone. The update locks are taken at the key select, earlier than the statement would take them, and held to the commit, as `FOR UPDATE` does on PostgreSQL and MySQL. Above about 5,000 rows SQL Server escalates those locks to an exclusive table lock, from the key select to the commit.
- The reads of an upsert by its conflict values are not locked: a row another transaction inserts with a conflicting value between the before read and the upsert is reported as inserted, though the upsert updated it. On MySQL that before read also opens the transaction's `REPEATABLE READ` snapshot. If another session deletes a conflicting row between that read and the statement, the after-read's lock on the missing key takes a gap lock on MySQL until the transaction ends.
- An upsert is not confined: unlike an update or delete, a row that starts to match its conflict values after the before read is still written by it, and reported as inserted (the item above).
- Under MSSQL `SNAPSHOT` isolation the transaction's first read, the capture's key select or before read, fixes the snapshot.
- Without any transaction (every interested observer asks for none and the caller opened none), the key select, the before read, the statement and the after read are four separate statements, each committed on its own: other writers can change the rows in between, and an observer that throws cannot undo a statement that has already committed.

## Read replicas

The before and after reads are raw `driver.select()` statements, which never leave the primary. The key select is a model select sent with `.onPrimary()`, so an observer that asks for no transaction still never reads a lagging replica.

## Limits

`db.WriteCapture.MaxRows` (default `0`, no limit) refuses a captured statement that reaches more rows, before it runs, with `WriteCaptureLimitExceeded`. For an update or delete the rows are those the key select finds, those whose key has no key text included, and the key select reads at most `MaxRows + 1` keys, so the count in the message stops there; for an insert they are the rows it supplies, whatever their keys, and for an upsert also the rows its conflict values reach, those whose key has no key text included.

An upsert is also refused after it ran, when the read after it finds more rows by its conflict values than the limit (a row it inserted can be one more than the read before it found). The write has then reached the database without any observer seeing it:

- in the capture's own transaction (opened when an interested observer asks for one and the caller has none) the refusal rolls it back;
- in a caller's transaction only the caller's rollback undoes it, and a caller that catches `WriteCaptureLimitExceeded` and commits keeps it;
- without any transaction it has already committed.

```json
{ "db": { "WriteCapture": { "MaxRows": 10000 } } }
```

- The model needs a single-column primary key. A captured write of a model with a composite key fails with `write capture: <Model> needs a single-column primary key, it has <n>`.
- An insert whose keys the driver does not report (a multi-row insert without `RETURNING` on SQLite or MSSQL, an insert split into several statements, an insert builder made without `ModelBase.insert`) reaches the observers with `unknownKeys: true` and no rows. What to do then is the observer's decision. The keys of an insert that supplies none are what the connection's `ServerResponseMapper.insertedKeys()` reports: by default the keys in the `RETURNING` rows; without them, only what the connection package's own rule reports ([MySQL](../orm-mysql/04-inserts-and-generated-keys.md), [MSSQL](../orm-mssql/04-inserts-and-upserts.md), [SQLite](../orm-sqlite/05-inserts-and-upserts.md)). A connection package that has no rule of its own reports no keys for an insert without `RETURNING`.
- A row whose primary key value has no key text (a `BLOB` key without a converter that names it, a date) is not in `rows`; the statement reaches the observers with it counted in `keylessRows`. An upsert that supplies such a key reaches them with `unknownKeys: true` and `keylessRows: 0` instead, as its rows cannot be found by that key.
- A captured update or delete whose key select reads an integer primary key above JavaScript's safe range as a number is refused before it is sent, with `InvalidOperation` (`write capture: a delete of <Model> reaches a row whose primary key the connection returned as <n>, a number outside the safe integer range that may have been rounded, so the statement cannot be confined to the rows it reaches; ...`). Such a number may be rounded (`9007199254740993` reads as `9007199254740992`), and bound back by the confinement it would name another row or none: the statement would skip the row its where reached. SQLite (node-sqlite3) reads every `INTEGER` as a number, and MySQL does with `supportBigNumbers` off (the default of `@spinajs/orm-mysql`); PostgreSQL, PGlite and SQL Server return a `BIGINT` as a string, which keeps its value. An integral `REAL` key above the safe range is refused too, as it cannot be told from a rounded integer. Inserts and upserts run as written; such a row counts in `keylessRows`. A statement no observer takes is sent unchanged.
- An update that writes the primary key reaches the observers with `after: undefined` for the old key, as if the row were gone, and the row under its new key is not reported. An observer that keys its records by the primary key refuses such updates itself.
- The key select copies the where clauses the statement has when the capture runs (order 91): those from its creation and from middlewares of a lower order. Restrictions a later middleware adds (the authz access lists, order 100) and the `LIMIT` of a delete are not in it, so it may find rows the statement leaves alone. They reach the observers as unchanged rows and count against `MaxRows`, and a delete then reads them again after the statement.
- A soft delete of a `@SoftDelete` model is an update of its deleted-at column and reaches the observers as one.

## Tables that must be observed

`db.WriteCapture.Required` lists table names. An insert, update or delete of a model whose table is listed is refused with `WriteCaptureRequired` when no registered observer takes it, that is when every `interest()` answered `undefined`. A write of a listed table that goes past its model is refused too, because no observer is ever handed it. The list is empty by default, and an empty list refuses nothing.

```json
{ "db": { "WriteCapture": { "Required": ["invoice", "invoice_line"] } } }
```

Use it for a record that must be complete while only some processes load the observer that keeps it: row history registered by an integration package, a changelog. A worker, a command or a migration that shares the configuration and writes the table without that package fails on its first write of the table, instead of writing rows the record never sees, as long as no other observer takes the table's writes in that process (raw SQL passes, see below):

```text
write capture: Invoice writes invoice, a table db.WriteCapture.Required lists, and no WriteObserver takes this update; load the package that observes invoice in this process or take the table off the list
```

- **Any observer satisfies the list.** An observer that takes the statement satisfies it whatever it keeps: a history that excludes or masks a column, a cache, the application's own observer, or `@spinajs/authz-orm`'s ancestor and changelog observers on an `@AccessResource` model. With `invoice` listed and `Invoice` marked `@AccessResource`, a process that loads `@spinajs/authz-orm` but not `@spinajs/orm-history` writes invoices without refusal and without history. List a table only where the observer the list is meant for is the only one that takes its writes. A follow-up change closes this: then only a full history that states what it leaves `unrecorded` satisfies the list.
- The write is refused before its statement is sent, so no row changes. Inside a caller's transaction the caller gets the error and decides what happens to the rest of the transaction.
- `WriteCaptureRequired` extends `InvalidOperation`.
- A name is compared with the model's table name (`@Model('invoice')`), or with the table a builder writes, without case, on every connection: `Invoice` guards `invoice`. On a database that tells two tables apart by case alone (PostgreSQL with quoted names), listing one of them guards both, which is the safe side.
- Only the table part of a name is compared, in the list and in the write: `invoice`, `public.invoice`, `"public"."invoice"`, `` `shop`.`invoice` `` and `[dbo].[invoice]` all name `invoice`. The schema is not compared, whether it is in the name or set with `.database('shop')`, and a table alias (`.from('invoice', 'i')`) is not the table. A write past the model whose name has no table part to read (an unclosed quote, an empty part: `"invoice`, `shop.`), or that names no table at all (`driver.insert().values(row)` without `into()`), is refused while the list names any table; under an empty list such a builder fails at the database as before.
- At boot the ORM warns about each listed name that no model registered in the process has, so a misspelt name is reported. It is a warning, not a refusal: a process may lack the models of a table that another process writes, and there only the table's writes that go past a model are refused.
- A model class that carries no ORM decorator of its own (a subclass that inherits its table from a decorated parent) is not checked, and its writes pass.
- The list is one value. When two configuration sources set it (a base file and an environment file, two files of one directory), the later one replaces the earlier and its tables are no longer checked. Write the whole list in one place.
- The question is asked per statement, and any observer answers it: the list does not know which observer is meant. An observer that leaves some statements of a listed table alone gets those statements refused: the `InvoiceStatusLog` above skips an update that does not write `status`, and `@spinajs/orm-history` in column mode skips an update that writes no tracked column. List a table only when its observer takes every write of it.
- A write of a listed table that goes past its model is refused before its statement is sent, with the same error class and this message:

  ```text
  write capture: an insert of invoice, a table db.WriteCapture.Required lists, does not go through the table's model, so no WriteObserver can take it; write it through its model, or with raw SQL where it must not be recorded
  ```

  Such a write is an insert (an upsert included), update, delete or truncate builder without a model (`driver.insert().into('invoice')`, `driver.update().in('invoice')`, `driver.del().from('invoice')`, `driver.truncate('invoice')`), the helpers built on them (`insertChunked`, `deleteChunked`, `purgeBatch`, `bumpVersionRow`), `Invoice.truncate()`, and a model builder pointed at the table with `into()`, `in()` or `from()`. A model builder writes another table when the name it is pointed at differs from its model's table name in any way, case and quoting included. The name is sent as one identifier, quotes included, not as a schema and a table: `Invoice.update(...).in('archive.invoice')` and `in('public.invoice')` write a table named `archive.invoice` or `public.invoice`, and `in('"invoice"')` one whose name holds the quotes. `in('INVOICE')` is another table on PostgreSQL, and the capture counts it as one on every database: where the database takes it for `invoice`, a write through that spelling of a table the list does not name is not handed to the observers. A schema is chosen through the connection (PostgreSQL: `Options.Schema`) or `.database()` where the driver qualifies with it. No observer can take it, so an observer of the table does not let it through. A migration or seed that fills a listed table writes it through its model.
- Raw SQL (`driver.schema().raw()`, `executeSql()`, `RawQuery`, `driver.executeOnDb()`), a builder handed to `driver.execute()` directly, schema builders (a table clone with its rows included) and cascades or triggers in the database pass, listed or not: raw SQL is the one deliberate way to write a listed table that nobody records. Its table cannot be read from the text, and the check does not try.
- The framework's own builders without a model are judged like the application's. The ORM's migration table and its lock table pass because no list names them; list them and migrations stop. These framework writes go past a model, so each is refused with the message above (`an insert of …`, `an update of …`, `a delete of …` or `a truncate of …`) once its table is listed:
  - `RowLease` of `@spinajs/durable` writes its claim columns into the leased table past its model, so a listed table cannot be leased: `claim()`, `renew()` and `release()` throw `WriteCaptureRequired` (`an update of invoice, …`). Do not list a table you lease.
  - `@spinajs/session-provider-db`: `DbSessionStore.truncate()` calls `DbSession.truncate()`, refused when `user_sessions` is listed (`a truncate of user_sessions, …`). Its other writes go through `DbSession` and are judged as model writes. Delete sessions through the model (`DbSession.destroy().where(...)`) instead of `truncate()`.
  - `@spinajs/authz-rbac`: `bumpVersion()` writes `authz_version` with bare builders (`an update of authz_version, …`), so every write of its database assignment, link and rule stores fails. Do not list `authz_version`.
  - `@spinajs/email-verification-orm`: its store writes `email_verification_verdicts`, `email_verification_sources`, `email_verification_entries` and `email_verification_meta` past a model. Do not list them.
  - The audit trail tables of `@spinajs/audit-orm`, the queue outbox of `@spinajs/queue`, the upload store of `@spinajs/upload`, `fs_acl` of `@spinajs/authz-fs`, and some updates and deletes of `users` and user metadata by `@spinajs/users`: list such a table only once its writes go through its model.
- A value that is not a list is refused by the configuration check at boot and by `Configuration.set()`, and so is an empty name in it. So is any key under `db.WriteCapture` other than `MaxRows` and `Required`, so a misspelt `Required` does not switch the check off. A misspelt section name (`db.WriteCaptur`) is not refused: the `db` section holds keys of many packages. A number in the list is read as its text: `[7]` becomes `["7"]`.

## What the capture does not see

Only statements built on a model reach the capture. It does not see:

- builders without a model: `driver.insert()`, `driver.update()`, `driver.del()`, `driver.truncate()`, `insertChunked`, `Model.truncate()` (a write of a table `db.WriteCapture.Required` lists is refused, see above);
- a model builder pointed at another table with `into()`, `in()` or `from()` (`Invoice.update(...).in('invoice_2024')`): it is sent as compiled; a write of a table `db.WriteCapture.Required` lists is refused, see above;
- `RawQuery` statements, `driver.execute()` with a compiled expression, `driver.executeOnDb()` and raw SQL;
- schema builders;
- rows the database changes by itself: foreign-key `ON DELETE CASCADE` or `SET NULL`, and triggers;
- writes of other services to the same database.
