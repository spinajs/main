# Schema builder

The schema builder creates, alters and drops database objects: tables, columns, indexes, foreign keys, views, databases and scheduled events. You use it inside migrations through `connection.schema()`. Each call builds a statement that runs when you `await` it, compiled to SQL by the connection's dialect.

## How it works

1. `OrmDriver.schema()` resolves a `SchemaQueryBuilder` from the connection's child container. `OrmDriver.index()` and `OrmDriver.truncate(table)` return the two builders that sit outside it.
2. A `SchemaQueryBuilder` method creates one statement builder. Methods that take a callback (`createTable`, `alterTable`, `createView`, `createEvent`, `cloneTable`, `createDatabase`) call it synchronously with the new builder and return that builder.
3. Inside the callback, column methods such as `table.int('Id')` push a `ColumnQueryBuilder` (or an `AlterColumnQueryBuilder` in `alterTable`) and return it for chaining modifiers.
4. `await builder` calls `Builder.then()`, which calls `Builder.execute()`. Execution runs every registered `QueryMiddleware.beforeQueryExecution()`, then `OrmDriver.execute(builder)`.
5. The driver calls `builder.toDB()`. `toDB()` resolves the dialect compiler for that builder (`TableQueryCompiler`, `AlterTableQueryCompiler`, `CreateViewCompiler`, ...) from the container and returns one `ICompilerOutput` or an array of them.
6. The driver sends the SQL to the database. A builder runs at most once: awaiting it again resolves with the memoized result.
7. A compiler throws `MethodNotImplemented` or `NotSupported` for a clause its engine does not have. The SQL compilers throw `InvalidArgument` for unsafe names (see [Important behaviour](#important-behaviour)).

```mermaid
sequenceDiagram
  participant M as Migration up()
  participant S as SchemaQueryBuilder
  participant T as TableQueryBuilder
  participant D as OrmDriver
  participant C as Dialect compiler
  M->>S: connection.schema().createTable('orders', cb)
  S->>T: new TableQueryBuilder, cb(table)
  S-->>M: TableQueryBuilder (not executed)
  M->>T: await
  T->>D: execute(builder)
  D->>T: toDB()
  T->>C: resolve TableQueryCompiler, compile()
  C-->>D: ICompilerOutput[]
  D-->>M: result
```

## Entry points

| Method | Returns | Statement |
| --- | --- | --- |
| `schema().createTable(name, cb)` | `TableQueryBuilder` | `CREATE TABLE` |
| `schema().alterTable(name, cb)` | `AlterTableQueryBuilder` | `ALTER TABLE`, one statement per alteration |
| `schema().dropTable(name, schema?)` | `DropTableQueryBuilder` | `DROP TABLE` |
| `schema().cloneTable(cb)` | `CloneTableQueryBuilder` | structure copy, optionally with `INSERT ... SELECT` |
| `schema().tableExists(name, schema?)` | `Promise<boolean>` | dialect-specific existence probe |
| `schema().createView(name, cb)` | `CreateViewQueryBuilder` | `CREATE VIEW` |
| `schema().dropView(name, schema?)` | `DropViewQueryBuilder` | `DROP VIEW` |
| `schema().createPolicy(name, table, cb)` | `CreatePolicyQueryBuilder` | `CREATE POLICY` (PostgreSQL and PGlite only) |
| `schema().dropPolicy(name, table)` | `DropPolicyQueryBuilder` | `DROP POLICY` (PostgreSQL and PGlite only) |
| `schema().rowSecurity(table)` | `RowSecurityQueryBuilder` | `ALTER TABLE ... ENABLE / DISABLE / FORCE / NO FORCE ROW LEVEL SECURITY` (PostgreSQL and PGlite only) |
| `schema().createDatabase(name, cb?)` | `CreateDatabaseQueryBuilder` | `CREATE DATABASE` |
| `schema().dropDatabase(name)` | `DropDatabaseQueryBuilder` | `DROP DATABASE` |
| `schema().createEvent(name, cb)` | `EventQueryBuilder` | `CREATE EVENT` |
| `schema().dropEvent(name)` | `DropEventQueryBuilder` | `DROP EVENT` |
| `schema().raw(query, bindings?)` | `RawSchemaQueryBuilder` | the given SQL, passed through |
| `schema().createSchema(name, cb?)`, `schema().dropSchema(name, drop)` | `CreateSchemaQueryBuilder`, `DropSchemaQueryBuilder` | the engine's schema statements, see [Schemas](#schemas) |
| `schema().schemaExists(name)`, `tablesIn(name?)`, `schemaComment(name)` | `Promise` | catalog reads, see [Schemas](#schemas) |
| `driver.index()` | `IndexQueryBuilder` | `CREATE [UNIQUE] INDEX`, or `DROP INDEX` after `drop()` |
| `driver.truncate(table)` | `TruncateTableQueryBuilder` | `TRUNCATE TABLE` |

The optional `schema` argument of `dropTable`, `dropView` and `tableExists` qualifies the name with a schema or database, through `QueryBuilder.database()`.

## Tables

### `TableQueryBuilder`

| Method | Effect |
| --- | --- |
| `<columnType>(name, ...args)` | Adds a column; see [Column types](#column-types). |
| `increments(name)` | Shorthand for `int(name).autoIncrement().notNull().primaryKey()`. |
| `uuid(name)` | Shorthand for `binary(name, 16)`, the 16-byte form `UuidConverter` writes. |
| `foreignKey(column)` | Adds a `ForeignKeyBuilder` for `column` and returns it. |
| `ifExists()` | The SQL compilers emit `CREATE TABLE IF NOT EXISTS`. |
| `temporary()` | `CREATE TEMPORARY TABLE`. |
| `comment(text)`, `charset(name)` | Store the value only. No shipped compiler emits a table comment or charset, and both return `void`. |

Several columns marked `primaryKey()` form a composite key: the SQL compiler emits one table-level `PRIMARY KEY (a, b)`.

### Column types

`ColumnType` lists every column method. Both `TableQueryBuilder` and `AlterTableQueryBuilder` get one method per value, generated at load time.

| Method | `ColumnType` | Extra arguments |
| --- | --- | --- |
| `int`, `bigint`, `tinyint`, `smallint`, `mediumint` | `INTEGER`, `BIG_INTEGER`, `TINY_INTEGER`, `SMALL_INTEGER`, `MEDIUM_INTEGER` | none |
| `string` | `STRING` | `length?` (`VARCHAR(255)` in the SQL compiler when omitted) |
| `text`, `tinytext`, `mediumtext`, `longtext` | `TEXT`, `TINY_TEXT`, `MEDIUM_TEXT`, `LONG_TEXT` | none |
| `float`, `double`, `decimal` | `FLOAT`, `DOUBLE`, `DECIMAL` | `precision?`, `scale?` |
| `boolean`, `bit` | `BOOLEAN`, `BIT` | none |
| `date`, `dateTime`, `time`, `timestamp` | `DATE`, `DATE_TIME`, `TIME`, `TIMESTAMP` | none |
| `enum` | `ENUM` | `values: any[]` |
| `set` | `SET` | `allowed: string[]` (`TableQueryBuilder` only) |
| `json` | `JSON` | none |
| `binary` | `BINARY` | `size: number` |
| `tinyblob`, `mediumblob`, `longblob` | `TINY_BLOB`, `MEDIUM_BLOB`, `LONG_BLOB` | none |

`smalltext` is declared on both builders but has no `ColumnType` value, so calling it throws `TypeError: table.smalltext is not a function`. Use `text`.

How each type maps to SQL is dialect business: see [`@spinajs/orm-sql` compilers](../orm-sql/02-query-compilers.md#ddl) and the [SQLite type mapping](../orm-sqlite/04-schema-and-ddl.md#type-mapping).

`dateTime()` and `timestamp()` create the dialect's instant type and hold UTC: `TIMESTAMPTZ(3)` on PostgreSQL, `DATETIME(3)` and `TIMESTAMP(3)` on MySQL (in the session zone, `TimeZone`, see [MySQL connection](../orm-mysql/01-mysql-driver.md); `TIMESTAMP` ends in 2038), `DATETIMEOFFSET(3)` on MSSQL, and ISO-8601 UTC text in a `TEXT` column on SQLite. `default().dateTime()` is the database clock: `CURRENT_TIMESTAMP`, `CURRENT_TIMESTAMP(3)`, `SYSDATETIMEOFFSET()`, `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`.

### `ColumnQueryBuilder`

Every modifier returns the column builder, except `default()`.

| Method | Effect |
| --- | --- |
| `notNull()` | `NOT NULL`. Columns are nullable by default. |
| `unique()` | `UNIQUE`. |
| `unsigned()` | `UNSIGNED`. |
| `autoIncrement()` | Dialect auto-increment (`AUTO_INCREMENT`, `AUTOINCREMENT`, `IDENTITY(1,1)`). |
| `primaryKey()` | Marks the column as (part of) the primary key. |
| `comment(text)` | Column comment. |
| `charset(name)`, `collation(name)` | Column character set and collation. |
| `exact()` | Compares and orders the column byte for byte: the driver's binary collation. An explicit `collation()` wins. String and text columns only: on any other column type it throws `InvalidArgument` naming the column. See [Exact columns](#exact-columns). |
| `default()` | Returns a `DefaultValueBuilder`; each of its methods returns the column builder. |

| `DefaultValueBuilder` method | Default value |
| --- | --- |
| `value(val: string \| number)` | A literal. |
| `date()` | The current date. |
| `dateTime()` | The database's current instant, at the column's precision. |
| `raw(query: RawQuery)` | The given SQL expression. |

`InlinePrimaryKey` is a public flag the dialect compilers clear to move a key to a table-level constraint (SQLite does this for composite keys). Leave it alone.

### Foreign keys

`table.foreignKey(column)` returns a `ForeignKeyBuilder`.

| Method | Effect |
| --- | --- |
| `references(table, primaryKey)` | Parent table and its key column. |
| `onDelete(action)` | `ON DELETE` action. Default `ReferentialAction.NoAction`. |
| `onUpdate(action)` | `ON UPDATE` action. Default `ReferentialAction.NoAction`. |
| `cascade()` | Sets both actions to `ReferentialAction.Cascade`. |

| `ReferentialAction` | SQL |
| --- | --- |
| `Cascade` | `CASCADE` |
| `SetNull` | `SET NULL` |
| `Restrict` | `RESTRICT` |
| `NoAction` | `NO ACTION` |
| `SetDefault` | `SET DEFAULT` |

### Altering a table

`alterTable(name, cb)` hands the callback an `AlterTableQueryBuilder`. Its column methods return an `AlterColumnQueryBuilder`, a `ColumnQueryBuilder` with an alteration mode.

| Method | `ColumnAlterationType` | Effect |
| --- | --- | --- |
| `addColumn()` | `Add` | Adds the column. This is the default mode. |
| `modify()` | `Modify` | Replaces the existing column's definition. See [Modifying a column](#modifying-a-column). |
| `rename(newName)` | `Rename` | Renames the column; `OldName` keeps the name you passed to the column method. MSSQL sends `sp_rename`. |
| `after(column)` | n/a | Places the column after `column`. MySQL only: SQLite ignores it, PostgreSQL logs a warning and appends, MSSQL throws `NotSupported`. |

| `AlterTableQueryBuilder` method | Effect |
| --- | --- |
| `dropColumn(column)` | Drops the column; the name is quoted like every other identifier. Returns `void`. |
| `rename(newTableName)` | Renames the table (`RENAME TO`; `sp_rename` on MSSQL). Returns `void`. |
| `dropUnique(columns)` | Drops every unique key over exactly `columns`, whatever the database named it; see [Drop a unique key the database named](#drop-a-unique-key-the-database-named). Returns `void`. |

`default()` returns the column typed as `ColumnQueryBuilder`, which has no `addColumn()` or `modify()`. Set the mode first, or keep a reference to the column:

```ts
await connection.schema().alterTable('invoices', (table) => {
  const dueDays = table.int('DueDays');
  dueDays.default().value(14);
  dueDays.addColumn();
});
```

### Modifying a column

`modify()` replaces the whole column definition, as MySQL's `MODIFY` does: restate `notNull()` and the default, or they are dropped. Each driver spells it its own way.

| Driver | SQL | Limits |
| --- | --- | --- |
| MySQL | `ALTER TABLE t MODIFY <definition>` | none |
| PostgreSQL | `ALTER COLUMN c TYPE <type> USING c::<type>`, then `SET` / `DROP NOT NULL` and `SET` / `DROP DEFAULT` | A type the old one has no cast to fails. |
| MSSQL | `ALTER TABLE t ALTER COLUMN <definition>`, with `NULL` appended unless `notNull()` | `default()`, `unique()`, `primaryKey()` and `autoIncrement()` in a modify throw `NotSupported`. |
| SQLite | Rebuilds the table in a transaction, keeping its rows, indexes and triggers | The modify must be alone in its `alterTable()`. Refused while foreign keys are enforced and another table references this one. See [SQLite `ALTER TABLE`](../orm-sqlite/04-schema-and-ddl.md#alter-table-limitations). |

### Exact columns

`exact()` declares the column so that comparison, `UNIQUE` and ordering go byte for byte: case and accent variants are different values. Use it for keys such as paths, tokens or external subject ids, where `Report.pdf` and `report.pdf` are two rows. An explicit `collation()` wins over the clause below. String and text columns only: on any other column type it throws `InvalidArgument` naming the column.

| Driver | Clause |
| --- | --- |
| MySQL | `CHARACTER SET 'utf8mb4' COLLATE 'utf8mb4_bin'`; with `charset(name)`, `CHARACTER SET '<name>' COLLATE '<name>_bin'` |
| PostgreSQL | `COLLATE "C"` |
| MSSQL | `COLLATE Latin1_General_100_BIN2`, and a `string()` column is written `NVARCHAR(n)`: a binary collation on `VARCHAR` limits it to code page 1252 |
| SQLite | none: `BINARY` is the default collation |

MySQL's `_bin` collations and MSSQL's `=` still ignore trailing blanks. To compare byte for byte, trailing blanks included, use `whereExactly(column, value)` on a builder, or `SqlExpressions.equalsExactly()` in raw SQL; see [SQL helpers](17-sql-helpers.md#dialect-expressions).

### Indexes

`driver.index()` returns an `IndexQueryBuilder`. It is not part of `SchemaQueryBuilder`.

| Method | Effect |
| --- | --- |
| `name(name)` | Index name. |
| `table(name)` | Table to index. |
| `columns(names)` | Indexed columns, in order. |
| `unique()` | `CREATE UNIQUE INDEX`. |
| `nullsNotDistinct()` | With `unique()`: the index treats `NULL`s as equal (`NULLS NOT DISTINCT`). PostgreSQL 15 or later and PGlite; other drivers throw `NotSupported`. |
| `drop()` | Drops the index named by `name()` instead of creating it. MySQL and MSSQL emit `DROP INDEX <name> ON <table>`; SQLite and PostgreSQL, where index names are schema-wide, `DROP INDEX <name>`. |

### Drop a unique key the database named

`dropUnique(columns)` in an `alterTable()` drops every unique key over exactly `columns`, in that order. Use it when a migration has to remove a unique key whose name the database picked, such as the constraint behind a column `unique()`.

```ts
await driver.Transactions.schemaChange(async () => {
  await driver.schema().alterTable('teams', (table) => table.dropUnique(['slug']));
  await driver.index().table('teams').name('teams_tenant_slug').columns(['tenant_id', 'slug']).unique();
});
```

- A unique constraint and a unique index over the same columns are both dropped: after the execution no unique key over them is left.
- The primary key never matches. Neither does a partial (filtered) unique index, an expression index or a prefix index.
- With no matching key it throws `OrmException` (`table teams has no unique key over (slug)`) and changes nothing.
- Several `dropUnique()` calls in one `alterTable()` run in call order, each on its own; wrap them in `driver.Transactions.schemaChange()` to make them one change.
- The `alterTable()` may change nothing else: a column, a dropped column or a rename next to a `dropUnique()` throws `NotSupported` (`drop a unique key in an alterTable() of its own`) before anything runs. `toDB()` on it throws `NotSupported` too: the statements depend on what the catalog holds.
- `driver.Transactions.schemaChange(run)` runs `run` in a transaction a schema change may rebuild a table in. It is `driver.transaction()` unless the engine's `Transactions` subclass overrides it, as `SqliteTransactions` does.

| Driver | `dropUnique()` |
| --- | --- |
| PostgreSQL, PGlite | `ALTER TABLE ... DROP CONSTRAINT` for a constraint, `DROP INDEX` otherwise, in one transaction |
| MySQL | `DROP INDEX ... ON`; MySQL DDL commits on its own, so there is no transaction |
| MSSQL | `ALTER TABLE ... DROP CONSTRAINT` for a constraint, `DROP INDEX ... ON` otherwise, in one transaction |
| SQLite | `DROP INDEX` for a `CREATE UNIQUE INDEX`; a column or table `UNIQUE` by rebuilding the table without it. `Transactions.schemaChange()` turns `PRAGMA foreign_keys` off around the change and checks the keys before the commit; see [SQLite](../orm-sqlite/04-schema-and-ddl.md#drop-a-unique-key) |

The builder hands each drop to the `TableKeyOperations` subclass the driver registers in its container; without one the execution throws `NotSupported` naming the driver class (`driver MyOrmDriver cannot drop a unique key`).

### Drop, truncate, clone, exists

| Builder | Methods | Notes |
| --- | --- | --- |
| `DropTableQueryBuilder` | `ifExists()` | `DROP TABLE [IF EXISTS]`. |
| `TruncateTableQueryBuilder` | none | SQLite emits `DELETE FROM` and keeps its auto-increment counter. |
| `CloneTableQueryBuilder` | `shallowClone(src, target)`, `deepClone(src, target, filter?)` | A shallow clone copies the structure. A deep clone also copies the rows, filtered by the `SelectQueryBuilder` callback when given. Both return the builder synchronously and run nothing: the clone runs when the builder (or the `cloneTable()` result) is awaited. MySQL only: the other drivers throw `MethodNotImplemented`. |
| `TableExistsQueryBuilder` | none | Used by `tableExists()`; each dialect registers its own `TableExistsCompiler`. |
| `SchemaExistsQueryBuilder`, `TablesInQueryBuilder` | none | Used by `schema().schemaExists()` and `tablesIn()`; each dialect registers its own `SchemaExistsCompiler` (any row means the schema exists) and `TablesInCompiler` (one row per table or view, its name in column `name`). |

### Locking a table

There is no schema builder for a table lock. Inside a transaction, `driver.Transactions.lockTableShared(table)` keeps other writers off the table until the transaction ends; see [Shared table lock](08-transactions.md#shared-table-lock).

## Schemas

The schema questions and the schema DDL of a connection are methods of `driver.schema()`. A schema is a schema on PostgreSQL and MSSQL, a database on MySQL and an attached database on SQLite.

| Method | Returns | Behaviour |
| --- | --- | --- |
| `schemaExists(name)` | `Promise<boolean>` | Whether the schema exists on this connection. Runs a `SchemaExistsQueryBuilder` with the `SchemaExistsCompiler` the driver registers; throws `NotSupported` naming the driver class when it registers none. |
| `tablesIn(name?)` | `Promise<ReadonlySet<string>>` | The names of the tables and views of the schema, read in one statement; the connection's default schema without a name, empty for a schema that does not exist. Runs a `TablesInQueryBuilder` with the driver's `TablesInCompiler`; throws `NotSupported` when it registers none. |
| `schemaComment(name)` | `Promise<string \| null \| undefined>` | The comment of the schema; `null` when it has none, `undefined` when the schema does not exist. |
| `createSchema(name, cb?)` | `CreateSchemaQueryBuilder` | Creates the schema when awaited; rejects when it exists. `cb` gets the builder: `s.comment(text)` writes the comment in the same transaction, so no session sees the schema without it. Without a comment only the schema is created. |
| `dropSchema(name, drop)` | `DropSchemaQueryBuilder` | When awaited, in one transaction: locks the relations of the schema, waiting at most `drop.lockTimeoutMs`, checks the schema still carries `drop.comment` (`InvalidOperation` otherwise), answers `{ status: 'blocked', dependents }` when an object outside the schema depends on it, drops it, and leaves an empty schema of that name, commented `drop.tombstone`, in which every relation it held fails with `drop.refusal`. `{ status: 'busy', hint? }` when a lock is not granted in time; `hint`, when the driver gives one, says where the database shows the work that holds the schema. Nothing is dropped on `blocked` and `busy`; otherwise the answer is `{ status: 'dropped' }`. Run it outside a transaction. The types are `ISchemaDrop` for `drop` and `SchemaDropResult` for the answer. |
| `schemaCommentStatement(name, comment)` | `string` | The statement that gives the schema `comment`, with both quoted, for an operator to run by hand. |
| `schemaNameRefusal(name)` | `string \| undefined` | Why the name cannot be a schema of its own on this database (a system schema, or a name the database cannot take as written), `undefined` when it can. PostgreSQL accepts only `a-z`, `0-9` and `_`, not starting with a digit, of at most 63 bytes, and refuses `pg_*`, `public` and `information_schema`. A reserved word such as `user` passes: every statement quotes the schema name. |

`schemaComment()`, `createSchema()`, `dropSchema()`, `schemaCommentStatement()` and `schemaNameRefusal()` run on the `SchemaOperations` the driver registers in its container (`@NewInstance()`, resolved with `[driver]`). PostgreSQL and PGlite register one; other drivers throw `NotSupported` naming the driver class (`driver MyOrmDriver cannot create, comment or drop schemas`). `createSchema()` and `dropSchema()` return builders: nothing runs until they are awaited or `execute()`d, and they pass the query middlewares like any other schema builder. `schemaComment()` runs a `SchemaCommentQueryBuilder` at once.

A class of your own implements five members: `comment(schema)`, `create(schema, comment)`, `commentStatement(schema, comment)`, `nameRefusal(schema)` and `drop(schema, drop)`, one for each method above.

```ts
const schema = driver.schema();

if (!(await schema.schemaExists('t_acme'))) {
  await schema.createSchema('t_acme', (s) => s.comment('tenant acme'));
}
const tables = await schema.tablesIn('t_acme'); // ReadonlySet<string>
const mark = await schema.schemaComment('t_acme'); // 'tenant acme'
const refusal = schema.schemaNameRefusal('pg_acme'); // 'pg_* names are reserved for system schemas'
const fix = schema.schemaCommentStatement('t_acme', 'tenant acme'); // COMMENT ON SCHEMA "t_acme" IS 'tenant acme'

const result = await schema.dropSchema('t_acme', {
  comment: 'tenant acme',
  tombstone: 'tenant acme was deleted',
  refusal: 'tenant acme was deleted; its schema holds no data',
  lockTimeoutMs: 5_000,
});
```

## Views

`createView(name, cb)` hands the callback a `CreateViewQueryBuilder`. Set the body with `as()`. A view without a body fails at compile time with `InvalidOperation`.

| Method | Effect |
| --- | --- |
| `as(body)` | The view body: a callback receiving a fresh `SelectQueryBuilder`, a ready `SelectQueryBuilder`, or a `RawQuery`. |
| `columns(names)` | Explicit view column names. |
| `orReplace()` | `OR REPLACE` (`OR ALTER` on MSSQL). |
| `ifNotExists()` | `IF NOT EXISTS`. |
| `temporary()` | `TEMPORARY` (`TEMP` on SQLite). |
| `algorithm(value: ViewAlgorithm)` | `ALGORITHM=`; one of `'UNDEFINED'`, `'MERGE'`, `'TEMPTABLE'`. |
| `security(value: ViewSecurity)` | `SQL SECURITY`; one of `'DEFINER'`, `'INVOKER'`. |
| `checkOption(option?: ViewCheckOption)` | `WITH CHECK OPTION`; with `'CASCADED'` or `'LOCAL'` it emits `WITH <option> CHECK OPTION`. |

`algorithm()`, `security()` and `checkOption()` throw `InvalidArgument` for a value outside the list, because these values reach the SQL unquoted. The body's bindings are inlined into the view SQL by the dialect's `LiteralQuoter`.

`dropView(name, schema?)` returns a `DropViewQueryBuilder` with `ifExists()`.

## Row level security policies

`createPolicy(name, table, cb)` hands the callback a `CreatePolicyQueryBuilder`. It is a where-builder: its conditions are the policy's `USING` clause, built with the same calls as a select's `where()`.

| Method | Effect |
| --- | --- |
| `for(command: PolicyCommand)` | `FOR <command>`; one of `'ALL'` (the default), `'SELECT'`, `'INSERT'`, `'UPDATE'`, `'DELETE'`. Any other value throws `InvalidArgument`. |
| `to(...roles)` | `TO <role>, ...`. Takes role names only and quotes them as identifiers. Without `to()` the policy applies to `PUBLIC`; `CURRENT_USER` and `SESSION_USER` cannot be written. |
| `restrictive()` / `permissive()` | `AS RESTRICTIVE` / `AS PERMISSIVE`; the last call wins. Without either no `AS` clause is written and the policy is permissive. A restrictive policy is ANDed with the others of its command, so no permissive policy can widen it. Restrictive policies alone grant no rows: a command needs at least one permissive policy that grants them, which the restrictive ones then narrow. |
| `where...()` | The `USING` clause. A sub-select correlates with the policy's table through `outer()`. |
| `withCheck(check)` | `WITH CHECK (true)` / `WITH CHECK (false)` for a boolean, or, for a function, `WITH CHECK (<conditions>)` built inside it like the `USING` clause (`this` is a where-builder of the policy's table). The last call wins. |

```ts
await connection.schema().createPolicy('documents_read', 'documents', (policy) => {
  policy
    .for('SELECT')
    .to('app_user')
    .whereExist(
      connection
        .select()
        .from('document_grants', 'authz_g')
        .whereColumn('document_id', '=', outer('id'))
        .whereIn('role', ['editor', 'viewer']),
    );
});
// CREATE POLICY "documents_read" ON "documents" FOR SELECT TO "app_user"
//   USING (EXISTS ( SELECT * FROM "document_grants" as "authz_g" WHERE "authz_g"."document_id" = "documents"."id" AND "authz_g"."role" IN ('editor','viewer') ))

await connection.schema().createPolicy('documents_insert', 'documents', (policy) => {
  policy.for('INSERT').withCheck(true);
});
// CREATE POLICY "documents_insert" ON "documents" FOR INSERT WITH CHECK (true)

// Next to permissive policies such as the two above, this one narrows them: a row outside the tenant is neither shown nor written.
await connection.schema().createPolicy('documents_tenant', 'documents', (policy) => {
  policy
    .restrictive()
    .for('ALL')
    .where('tenant_id', 't1')
    .withCheck(function () {
      this.where('tenant_id', 't1');
    });
});
// CREATE POLICY "documents_tenant" ON "documents" AS RESTRICTIVE FOR ALL USING ("tenant_id" = 't1') WITH CHECK ("tenant_id" = 't1')

await connection.schema().dropPolicy('documents_read', 'documents').ifExists();
// DROP POLICY IF EXISTS "documents_read" ON "documents"
```

- Values are written as literals, not bound: PostgreSQL stores the policy as text. The dialect's `LiteralQuoter` writes them, as for a view body.
- A list of more than 1000 strings or numbers, which PostgreSQL binds as one array, is written as one untyped array literal: `"role" = ANY('{"editor","viewer",...}')`. PostgreSQL takes its element type from the column, so it works against `uuid` and enum columns as the bound array does.
- A policy whose `USING` would be empty throws `InvalidArgument` unless its command is `INSERT`, because PostgreSQL skips a policy without an expression: a restrictive policy without `USING` restricts nothing, a permissive one grants nothing. That covers a policy without any where call and where calls that add no condition (`where(undefined)`, `whereAll(() => {})`, an empty group). An `INSERT` policy has no `USING` and is written with `WITH CHECK` only.
- A restrictive `INSERT` policy without `withCheck()` throws `InvalidArgument`: it has no `USING` to fall back to, so it would not narrow the rows the permissive policies let in. Restrictive `UPDATE` and `ALL` policies may leave out `WITH CHECK`, because PostgreSQL then checks written rows against their `USING`.
- `withCheck()` on a `SELECT` or `DELETE` policy, and any where call on an `INSERT` policy, throw `InvalidArgument` when the policy compiles (`toDB()`), so a migration fails when it is generated, not when PostgreSQL runs it. Put the conditions of an `INSERT` policy in `withCheck()`.
- `WITH CHECK` conditions that compile to nothing (an empty function, `where(undefined)`, an empty group) throw `InvalidArgument`; write `withCheck(true)` for a check that accepts every row. Their values are literals and their sub-selects correlate through `outer()`, as in `USING`.
- A `Kind` set to anything other than `'PERMISSIVE'` or `'RESTRICTIVE'`, or a `Command` set directly to a value outside the `for()` list, throws `InvalidArgument` when the policy compiles.
- PostgreSQL and PGlite only: every other driver throws `NotSupported` for both builders. Switch row level security itself with `rowSecurity(table)` (below).

### Switching row level security

`rowSecurity(table)` returns a `RowSecurityQueryBuilder`. A policy has no effect until row level security is enabled on its table, and the table owner bypasses it unless the table is forced.

| Method | Effect |
| --- | --- |
| `enable()` / `disable()` | `ENABLE` / `DISABLE ROW LEVEL SECURITY`; the last of the two calls wins. |
| `force()` / `noForce()` | `FORCE` / `NO FORCE ROW LEVEL SECURITY`: whether the table owner is subject to the policies too; the last of the two calls wins. |
| `whenNoPolicyLeft()` | Runs the statement only while no policy is left on the table, so policies another feature still keeps there stay enforced. Only with `disable()` / `noForce()`. |

```ts
await connection.schema().rowSecurity('documents').enable().force();
// ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY

await connection.schema().rowSecurity('documents').noForce().disable();
// ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY

await connection.schema().rowSecurity('documents').noForce().disable().whenNoPolicyLeft();
// DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = '"documents"'::regclass)
//   THEN ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY; END IF; END $$
```

- The switches go in one statement, always in the order `ENABLE`, `FORCE` / `NO FORCE`, `DISABLE`, whatever the order of the calls.
- A builder without any switch throws `InvalidArgument`, and so does `whenNoPolicyLeft()` next to `enable()` or `force()`.
- `whenNoPolicyLeft()` writes a `DO` block that reads the policy catalog and switches off in the same statement. It does not lock the table first: a policy another session creates between the read and the `ALTER TABLE` is not seen. When the table name holds `$$`, the block is quoted with the first `$do<n>$` tag the statement does not contain.
- Like the policy builders, it names the table without a schema: `.database()` with anything but the connection's database throws `NotSupported`.
- PostgreSQL and PGlite only; other drivers throw `NotSupported`.

## Databases

| Builder | Methods | Notes |
| --- | --- | --- |
| `CreateDatabaseQueryBuilder` | `ifNotExists()`, `charset(name)`, `collation(name)` | `Name` holds the database name, separate from `QueryBuilder.Database`. |
| `DropDatabaseQueryBuilder` | `ifExists()` | Drops the database with all its content. |

## Events

`createEvent(name, cb)` hands the callback an `EventQueryBuilder`: a job the database engine runs on a schedule. Check `connection.supportedFeatures().events` before you use it.

| Method | Effect |
| --- | --- |
| `every(value, unit)` | Repeat at the interval. |
| `at(dateTime)` | Run once at a luxon `DateTime`. |
| `fromNow(value, unit)` | Run once, the interval from now. |
| `starts(dateTime)`, `ends(dateTime)` | Window for a repeating event. |
| `preserve()` | Keep the event after its last run (`ON COMPLETION PRESERVE`). |
| `disabled()` | Create the event disabled. |
| `ifNotExists()` | `IF NOT EXISTS`. |
| `comment(text)` | Event comment. |
| `do(sql)` | The action: one `RawQuery` or `QueryBuilder`, or an array of them wrapped in `BEGIN ... END`. |

- `every()`, `at()` and `fromNow()` are mutually exclusive. A second schedule call throws `InvalidOperation`.
- `value` must be a positive integer, and `unit` an `EventIntervalUnit` (`'YEAR'`, `'QUARTER'`, `'MONTH'`, `'WEEK'`, `'DAY'`, `'HOUR'`, `'MINUTE'`, `'SECOND'`). Anything else throws `InvalidArgument`.
- The parsed interval is stored as an `IEventInterval` (`{ Value, Unit }`) in `Every` or `FromNow`.

`dropEvent(name)` returns a `DropEventQueryBuilder` with `ifExists()`.

## Raw statements

`schema().raw(query, bindings?)` returns a `RawSchemaQueryBuilder`, which passes `Query` and `Bindings` straight to the driver. It accepts a SQL string or a `RawQuery`; with a `RawQuery`, the `bindings` argument is ignored and the query's own bindings are used.

## Dialect support

Which statements and clauses work depends on the connection's driver. A compiler throws for what its engine lacks rather than emitting another dialect's SQL. A driver declares some schema features in `ISupportedFeature`: `events`, `nativeJson` (a JSON column type of its own; without it `json()` is stored as text), and the catalog reads `tableIndexes`, `tableForeignKeys` and `foreignKeyEnforcement` (see [Reading the catalog](#reading-the-catalog)). Check the rest against this table. PGlite follows the PostgreSQL column.

| Feature | MySQL | SQLite | MSSQL | PostgreSQL |
| --- | --- | --- | --- | --- |
| `createEvent` / `dropEvent` (`supportedFeatures().events`) | yes | throws `MethodNotImplemented` | throws `MethodNotImplemented` | throws `MethodNotImplemented` |
| `createDatabase` / `dropDatabase` | yes | throws `NotSupported` | yes, `charset()` throws `NotSupported` | yes, `ifNotExists()` throws `NotSupported` |
| `cloneTable` | yes | throws `MethodNotImplemented` | throws `MethodNotImplemented` | throws `MethodNotImplemented` |
| View `orReplace()` | `OR REPLACE` | throws | `OR ALTER` | `OR REPLACE` |
| View `ifNotExists()` | throws | yes | throws | throws |
| View `temporary()` | throws | yes | throws | yes |
| View `algorithm()` | yes | throws | throws | throws |
| View `security()` | yes | throws | throws | `WITH (security_invoker = ...)`, PostgreSQL 15 or later |
| View `checkOption()` | every form | throws | plain form only | every form |
| View with a database prefix | yes | yes | throws `MethodNotImplemented` | throws `NotSupported` for another database |
| `createPolicy` / `dropPolicy` / `rowSecurity` | throws `NotSupported` | throws `NotSupported` | throws `NotSupported` | yes |

See the dialect pages for the details: [MySQL](../orm-mysql/06-schema-views-and-events.md), [SQLite](../orm-sqlite/04-schema-and-ddl.md), [MSSQL](../orm-mssql/06-schema-dialect.md), [PostgreSQL](../orm-postgres/04-schema-ddl-and-reflection.md), and the [generic SQL compilers](../orm-sql/02-query-compilers.md).

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `DefaultValueBuilder<T>` | Builds the `DEFAULT` clause of a column; `ColumnQueryBuilder.default()` resolves it with the column as its owner. | `SqlDefaultValueBuilder` from `@spinajs/orm-sql` | Register a subclass against `DefaultValueBuilder` in the driver's container. |
| Schema compilers (`TableQueryCompiler`, `AlterTableQueryCompiler`, `ColumnQueryCompiler`, `IndexQueryCompiler`, `CreateViewCompiler`, `EventQueryCompiler`, ...) | Turn a builder into SQL. | The `Sql*` compilers of `@spinajs/orm-sql`, overridden per dialect | See [Architecture](12-architecture.md) and [overriding a compiler](../orm-sql/02-query-compilers.md#services-and-extension-points). |
| `TableKeyOperations` | `@NewInstance()`, resolved with `[driver]` by `alterTable()` with a `dropUnique()`. | One per driver: `PostgresTableKeyOperations`, `MySqlTableKeyOperations`, `MsSqlTableKeyOperations`, `SqliteTableKeyOperations` | Subclass and register it `.as(TableKeyOperations)` in the driver's `resolve()`. |
| `CatalogReader` | The executor of the catalog reads `tableInfo()`, `tableIndexes()`, `tableForeignKeys()` and `foreignKeysEnforced()`, resolved from the driver's container with `[driver]`. The base class refuses each read with `NotSupported`. | `SqliteCatalogReader`, `PostgresCatalogReader` (PostgreSQL and PGlite), `MySqlCatalogReader`, `MsSqlCatalogReader` | Subclass the engine's reader and register it `.as(CatalogReader)` in the driver's `resolve()`, after `super.resolve()`. |
| `SchemaOperations` | The executor `createSchema()`, `dropSchema()`, `schemaComment()`, `schemaCommentStatement()` and `schemaNameRefusal()` resolve from the driver's container with `[driver]`. | `PostgresSchemaOperations` (PostgreSQL and PGlite); none elsewhere | Subclass and register it `.as(SchemaOperations)` in the driver's `resolve()`. |
| `ISupportedFeature` | `driver.supportedFeatures()`; `events` gates the event API, `nativeJson` tells whether `json()` is a JSON type or text. | Declared by each driver | Implement `supportedFeatures()` in a custom driver; see [Adding a new SQL dialect](../orm-sql/07-adding-a-sql-dialect.md#feature-flags). |

### Builder state a compiler reads

A builder stores what its methods were given in public members. You read them only when you write a schema compiler.

| Builder | Members |
| --- | --- |
| `TableQueryBuilder` | `Table`, `Columns`, `ForeignKeys`, `CheckExists` (`ifExists()`), `Temporary` |
| `AlterTableQueryBuilder` | `Columns`, `NewTableName`, `DroppedColumns`, `DroppedUniques` |
| `ColumnQueryBuilder` | `Name`, `Type`, `Args` (length, precision, enum values), `NotNull`, `Unique`, `Unsigned`, `AutoIncrement`, `PrimaryKey`, `InlinePrimaryKey`, `Default`, `Comment`, `Charset`, `Collation`, `Exact` |
| `AlterColumnQueryBuilder` | The same, `AlterType`, `OldName`, `AfterColumn` |
| `ForeignKeyBuilder` | `ForeignKeyField`, `Table`, `PrimaryKey`, `OnDeleteAction`, `OnUpdateAction` |
| `IndexQueryBuilder` | `Name`, `Table`, `Columns`, `Unique`, `NullsNotDistinct`, `Drop` |
| `CloneTableQueryBuilder` | `CloneSource`, `Table` (the copy), `Shallow`, `Temporary`, `Filter` |
| `CreateViewQueryBuilder` | `Replace`, `IfNotExists`, `Temporary`, `Columns`, `Algorithm`, `Security`, `CheckOption`, `Body` |
| `CreatePolicyQueryBuilder` | `Name`, `Table`, `Command`, `Roles`, `Kind` (a `PolicyKind`), `Check`; its `Statements` are the `USING` clause |
| `RowSecurityQueryBuilder` | `Table`, `Enabled`, `Forced`, `OnlyWithoutPolicies` |
| `CreateDatabaseQueryBuilder` | `Name`, `Exists` (`ifNotExists()`), `Charset`, `Collation` |
| `EventQueryBuilder` | `Name`, `Every`, `FromNow`, `At`, `Starts`, `Ends`, `Preserve`, `Enabled`, `IfNotExists`, `Comment`, `Actions` |
| `CreateSchemaQueryBuilder`, `DropSchemaQueryBuilder` | `Schema`, and `Comment` or `Drop` |
| `DropTableQueryBuilder`, `DropViewQueryBuilder`, `DropDatabaseQueryBuilder`, `DropEventQueryBuilder`, `DropPolicyQueryBuilder` | `Exists` (`ifExists()`) |

## Important behaviour

- Nothing runs until you `await` the builder (or call `execute()`, `then()`, `catch()`, `finally()`). A builder that is only created is silently dropped.
- A builder executes at most once. Awaiting it again returns the memoized result and sends nothing.
- `toDB()` compiles without executing. Use it to preview the SQL a builder produces.
- `alterTable` and a deep `cloneTable` compile to several statements. `SqlDriver.execute()` sends them one after another, in compile order. Outside a transaction a pooled driver may run each on a different connection.
- Schema statements pass through query middlewares like every other builder: `QueryMiddleware.beforeQueryExecution()` runs before the driver call. See [Query middlewares](30-query-middlewares.md).
- A select builder given as a view body, as an event action or as the filter of a deep table clone is compiled into the schema statement and never runs on its own. `QueryExtension.onMerge` runs for it, and for every select embedded in it (`whereIn()`, `whereExist()`, groups, joins), each time the statement compiles, `toDB()` included, and may refuse the statement: `@spinajs/authz-orm` refuses one that carries `.accessible()` or `.within()`. An event action that is an update or a delete goes through `onMerge` itself, and so does every select in its conditions. No query middleware filters these selects.
- Names that reach the SQL unquoted are validated, not escaped: view options and event units against fixed lists in `@spinajs/orm`, and database charset and collation names against `[A-Za-z0-9_]` in `@spinajs/orm-sql`.
- DDL is not transactional on MySQL: a migration transaction does not undo a `CREATE TABLE`. See [MySQL: DDL is not transactional](../orm-mysql/06-schema-views-and-events.md#ddl-is-not-transactional) and [Migrations](10-migrations.md#transaction-modes).
- `TableQueryBuilder.ifExists()` emits `IF NOT EXISTS` in the SQL compilers, despite its name.

## Best practices

- Call `connection.schema()` on the `OrmDriver` your migration's `up()` receives, so the statement runs on that connection and inside its migration transaction.
- Write one migration for every driver: alter columns with `alterTable()` and `modify()`, drop indexes with `index().drop()`, and branch on `connection.supportedFeatures()` (`events`, `nativeJson`) rather than on `connection.Options.Driver`. A driver subclass registered under its own name reports the same features.
- Use `increments('Id')` for a single auto-increment key; on SQLite an auto-increment column cannot be part of a composite key.
- `InsertQueryBuilder.onDuplicate()` without columns derives its conflict columns from unique columns, and from the primary key only when no column is unique. Add `unique()` to a column you upsert on when it is not the key.
- Use `schema().tableExists()` before creating objects a peer process might have created; the migration service does exactly this for its own tracking tables.

## Patterns and antipatterns

```ts
// Don't: the builder is created but never awaited, so no SQL is sent
public async up(connection: OrmDriver) {
  connection.schema().createTable('orders', (table) => {
    table.increments('Id');
  });
}

// Do
public async up(connection: OrmDriver) {
  await connection.schema().createTable('orders', (table) => {
    table.increments('Id');
  });
}
```

```ts
// Don't: chaining after default() loses the alter-mode methods (compile error on addColumn)
await connection.schema().alterTable('invoices', (table) => {
  table.int('DueDays').default().value(14).addColumn();
});

// Do: addColumn() is the default mode, or set the mode before default()
await connection.schema().alterTable('invoices', (table) => {
  table.int('DueDays').addColumn().default().value(14);
});
```

```ts
// Don't: rename a table and change its columns in one alterTable. Except on MSSQL, the rename is sent first
// and the column statement still names the old table.
await connection.schema().alterTable('customers', (table) => {
  table.rename('clients');
  table.string('Email', 320).addColumn();
});

// Do: rename the table in an alterTable of its own
await connection.schema().alterTable('customers', (table) => {
  table.string('Email', 320).addColumn();
});
await connection.schema().alterTable('customers', (table) => {
  table.rename('clients');
});
```

## Examples

### Create the orders schema of a shop

```ts sample
import { Migration, OrmMigration, OrmDriver, ReferentialAction } from '@spinajs/orm';

@Migration('default')
export class CreateOrders_2026_10_01_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('customers', (table) => {
      table.increments('Id');
      table.string('Email', 320).notNull().unique();
      table.string('Name').notNull();
      table.dateTime('CreatedAt').notNull().default().dateTime();
    });

    await connection.schema().createTable('orders', (table) => {
      table.increments('Id');
      table.int('customer_id').notNull();
      table.decimal('Total', 10, 2).notNull().default().value(0);
      table.enum('Status', ['pending', 'paid', 'shipped']).notNull().default().value('pending');
      table.json('ShippingAddress');
      table.dateTime('CreatedAt').notNull().default().dateTime();

      table.foreignKey('customer_id').references('customers', 'Id').onDelete(ReferentialAction.Cascade);
    });

    await connection.index().name('orders_status_idx').table('orders').columns(['Status', 'CreatedAt']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('orders').ifExists();
    await connection.schema().dropTable('customers').ifExists();
  }
}
```

### Add a column to a table that already holds invoices

```ts sample
import { Migration, OrmMigration, OrmDriver } from '@spinajs/orm';

@Migration('default')
export class AddInvoiceDueDays_2026_10_02_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('invoices', (table) => {
      // A default makes NOT NULL legal on a populated table
      table.int('DueDays').notNull().default().value(14);
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('invoices', (table) => {
      table.dropColumn('DueDays');
    });
  }
}
```

### Widen a share-link token column and make it case-sensitive

```ts sample
import { Migration, OrmMigration, OrmDriver } from '@spinajs/orm';

@Migration('default')
export class WidenShareToken_2026_10_05_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    // modify() replaces the definition: NOT NULL is restated. On SQLite this rebuilds the table.
    await connection.schema().alterTable('share_links', (table) => {
      table.string('Token', 128).notNull().exact().modify();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('share_links', (table) => {
      table.string('Token', 64).notNull().modify();
    });
  }
}
```

### Expose paid orders as a view

```ts sample
import { Migration, OrmMigration, OrmDriver, RawQuery } from '@spinajs/orm';

@Migration('default')
export class CreatePaidOrdersView_2026_10_03_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createView('paid_orders', (view) => {
      view.columns(['Id', 'Total']).as(new RawQuery('SELECT Id, Total FROM orders WHERE Status = ?', ['paid']));
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropView('paid_orders').ifExists();
  }
}
```

### Purge expired password-reset tokens every hour

```ts sample
import { Migration, OrmMigration, OrmDriver, RawQuery } from '@spinajs/orm';

@Migration('default')
export class SchedulePasswordResetPurge_2026_10_04_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    if (!connection.supportedFeatures().events) {
      return;
    }

    await connection.schema().createEvent('purge_password_resets', (event) => {
      event
        .every(1, 'HOUR')
        .ifNotExists()
        .comment('Delete reset tokens older than a day')
        .do(new RawQuery('DELETE FROM password_resets WHERE CreatedAt < NOW() - INTERVAL 1 DAY'));
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    if (!connection.supportedFeatures().events) {
      return;
    }

    await connection.schema().dropEvent('purge_password_resets').ifExists();
  }
}
```

### Archive last year's orders into a copy table

`cloneTable()` works on MySQL only.

```ts sample
import { Migration, OrmMigration, OrmDriver } from '@spinajs/orm';

@Migration('default')
export class ArchiveOrders_2026_10_05_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    if (await connection.schema().tableExists('orders_archive')) {
      return;
    }

    await connection.schema().cloneTable((clone) => {
      clone.shallowClone('orders', 'orders_archive');
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('orders_archive').ifExists();
  }
}
```

## Reading the catalog

The schema builder reads the live catalog of its connection:

```ts
const columns = await driver.schema().tableInfo('posts');   // IColumnDescriptor[], or null for a missing table

// the optional reads: check the driver's flag first
if (driver.supportedFeatures().tableIndexes === true) {
  const indexes = await driver.schema().tableIndexes('posts');        // LiveIndex[]
}
if (driver.supportedFeatures().tableForeignKeys === true) {
  const keys = await driver.schema().tableForeignKeys('posts');       // LiveForeignKey[]
}
if (driver.supportedFeatures().foreignKeyEnforcement === true) {
  const enforced = await driver.schema().foreignKeysEnforced();       // boolean
}
```

Each read takes an optional schema after the table name, as `tableInfo()` does: a schema on PostgreSQL, a database on
MySQL and SQL Server, an attached database on SQLite.

- `LiveIndex { name, columns, unique, primary, inexact?, nullsNotDistinct? }`: every index of the table, sorted by name, columns in key order. `inexact: true` marks an index with an expression part (left out of `columns`) or a column prefix part (MySQL), whose `columns` do not say exactly what it compares.
  The primary key is one of them, with `primary: true`. `nullsNotDistinct: true` marks a unique index that treats `NULL`s as equal, on a driver that reads it.
- `LiveForeignKey { name, column, table, references, onDelete?, onUpdate? }`: one entry per column of a foreign
  key, in key order; actions are spelled `NO ACTION`, `RESTRICT`, `CASCADE`, `SET NULL` or `SET DEFAULT`.

sqlite, PostgreSQL (and PGlite), MySQL and SQL Server read indexes and foreign keys; only sqlite tells whether foreign
keys are enforced (`PRAGMA foreign_keys` on the connection that runs migrations). A read the driver does not answer
throws `NotSupported` naming the driver class (`driver MyOrmDriver cannot read the indexes of a table`), so check the
flag before calling. Index names that the server generates (a primary key's, a unique column's) differ per dialect.

The reads run on the `CatalogReader` the driver registers in its container (`@NewInstance()`, resolved with `[driver]`):
`SqliteCatalogReader`, `PostgresCatalogReader` (also PGlite), `MySqlCatalogReader`, `MsSqlCatalogReader`. They pass no
query middleware, and their statements join the transaction in scope.

Three helpers of `@spinajs/orm` turn catalog rows into these shapes when you write a `CatalogReader`:

| Helper | Does |
| --- | --- |
| `groupIndexColumns(rows)` | Builds the sorted `LiveIndex[]` from one `IndexColumnRow` per index column, given in key order: `{ name, column, unique, primary, prefix?, nullsNotDistinct? }`. `column: null` is an expression part, `prefix: true` a column prefix; both mark the index `inexact`. |
| `compareByName(a, b)` | The sort order of indexes and foreign keys. |
| `referentialRule(value)` | Normalises a referential action: `NO_ACTION` and `no action` become `NO ACTION`; empty becomes `undefined`. |

```ts
@NewInstance()
export class MyCatalogReader extends CatalogReader<MyOrmDriver> {
  public async tableIndexes(name: string): Promise<LiveIndex[]> {
    const rows = (await this.driver.executeOnDb(INDEX_COLUMNS_SQL, [name], QueryContext.Select)) as IndexColumnRow[];
    return groupIndexColumns(rows);
  }
}
```

## Related

- [Migrations](10-migrations.md): where schema statements run, and how they are tracked, locked and wrapped in transactions.
- [Connections](01-connections.md): `OrmDriver`, which owns `schema()`, `index()` and `truncate()`.
- [Query builder](05-query-builder.md): `SelectQueryBuilder` and `RawQuery`, used for view bodies, clone filters and event actions; also `ColumnMethods` aggregates.
- [Architecture](12-architecture.md): how a builder becomes SQL, and the compiler extension points.
- [`@spinajs/orm-sql`](../orm-sql/README.md): the generic SQL compilers behind every statement on this page.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md), [`@spinajs/orm-mysql`](../orm-mysql/README.md), [`@spinajs/orm-mssql`](../orm-mssql/README.md), [`@spinajs/orm-postgres`](../orm-postgres/README.md), [`@spinajs/orm-pglite`](../orm-pglite/README.md): dialect limits.
- [Session settings](34-session-settings.md): values a policy can compare with.
