# Model API

`ModelBase` gives every model class static methods to read and write rows (`get`, `where`, `insert`, `update`, `destroy`, ...) and instance methods to persist one loaded model. Use the static side for queries and bulk writes, the instance side for a single row you hold in memory.

## How it works

1. `@Model()` registers the class under `__models__` (see [Models](02-models.md)).
2. `Orm.resolve()` loads table info, wires relations, then calls `applyModelMixins()`, which binds every function of `MODEL_STATIC_MIXINS` onto each registered model class. `Orm.resolve()` applies no migration; `migrate-up` runs the migrations' `up()` and `data()` over an `Orm` that has already resolved.
3. A static call such as `Invoice.getOrFail(5)` runs the mixin. It calls `createQuery()`, which resolves the model's connection (`OrmConnection`), builds the builder in the connection's container, binds the model's query scopes and adds the default soft-delete and archive filters.
4. The mixin adds its conditions (`wherePk()`, ordering) and awaits the builder. The driver executes the SQL.
5. The builder creates a model per row through `__orm_model_factory__`, calls `hydrate()` and `takeSnapshot()` (see [Converters and hydration](04-converters-and-hydration.md)).
6. The mixin returns the result. `getOrFail()` throws `OrmNotFoundException` when no row matched.

```mermaid
sequenceDiagram
  participant App
  participant Invoice as Invoice (static mixin)
  participant QB as SelectQueryBuilder
  participant Driver as OrmDriver
  App->>Invoice: getOrFail(5)
  Invoice->>QB: createQuery(), select('*'), wherePk(5), order by key
  Invoice->>QB: firstOrFail()
  QB->>Driver: execute(compiled SQL)
  Driver-->>QB: rows
  QB->>QB: new Invoice(), hydrate(row), takeSnapshot()
  alt no row
    QB-->>App: throws OrmNotFoundException
  else row found
    QB-->>App: Invoice
  end
```

### Static methods

Every method below is bound by `Orm`. Before `Orm` resolves, or on a class without `@Model()`, the `ModelBase` stub throws `Not implemented`.

| Method | Returns | Behaviour |
| --- | --- | --- |
| `query()` | select builder | Builder over the model's table, no column list. |
| `select()` | select builder | Same, with `select('*')`. |
| `where(...)` | select builder | `select('*')` plus one `where()` call. Accepts `(column, value)`, `(column, operator, value)`, an object of column values, a `WhereFunction`, a `boolean` or a `Wrap`. |
| `all(page?, perPage?)` | select builder | All rows. With `page >= 0` and `perPage > 0` it adds `take(perPage).skip(page * perPage)`; `page` is zero-based. |
| `get(pk)` | `Promise<model>` | First row with this primary key. Resolves `undefined` when no row matches. |
| `getOrFail(pk)` | `Promise<model>` | As `get()`, throws `OrmNotFoundException` when no row matches. |
| `find(pks)` | `Promise<model[]>` | Rows matching any key in `pks`. An empty array matches nothing. |
| `findOrFail(pks)` | `Promise<model[]>` | As `find()`. Throws `Error` (`could not find all results for model <Name>`) when fewer rows than keys come back. |
| `first(callback?)` | `Promise<model>` | First row ordered by primary key ascending. Without a key it orders by `Unique` columns, then `@CreatedAt`, then `@UpdatedAt`. `callback` receives the builder. |
| `last(callback?)` | `Promise<model>` | As `first()`, descending. |
| `newest(callback?)` / `oldest(callback?)` | `Promise<model>` | First row by `@CreatedAt` descending / ascending. Throws `OrmException` when the model has no `@CreatedAt`. |
| `count(callback?)` | `Promise<number>` | `COUNT(*)` as a `number` on every driver (PostgreSQL's `bigint` count text is converted); `0` when nothing matches. |
| `exists(pk)` | `Promise<boolean>` | Selects only the key columns of the row with this key. With `pk === null` it checks whether the table has any row. |
| `insert(data, behaviour?)` | `Promise<IUpdateResult>` | Inserts one model, one plain object or an array and resolves the statement's result: it runs the statement, so no builder method can be chained on it (pass the behaviour as the second argument). See [Insert](#insert). Throws `OrmException` (`insert of relation <name> of <Model> needs the owner's key value (<foreign key>)`) right before its statement, before any query middleware's `beforeQueryExecution`, when a model in `data` has a belongs-to holding a target without its join-column value; the keys and versions the insert generated are put back then, so no element of an array keeps a generated key or a version. A `@Recursive()` belongs-to is checked only when its raw foreign-key column holds no value; otherwise that column is what is written. |
| `update(data)` | update builder | `UPDATE ... SET data`. Every value whose column has a converter (`@Json`, `@DateTime`, `@Int64`, `@Set`, `@Uuid`, ...) is converted by the connection's `ObjectToSqlConverter`, the one static `insert()` uses, so a replaced converter applies to both. With `StandardObjectToSqlConverter`, `undefined` values and `Virtual` and `@Ignore()` columns are left out, `null` goes through the column's converter, a model under a `@BelongsTo` name writes its key to the foreign-key column, any other value under a relation name is dropped, and a key that names neither a column nor a relation is bound as it is (a model whose table was missing when `Orm` resolved knows only its declared columns). Data that leaves no column, such as `{ Name: undefined }`, is refused like `update({})`. A `@DateTime` column accepts ISO 8601 and SQL-format (`YYYY-MM-DD HH:mm:ss`) strings; any other string makes `update(data)` throw `InvalidArgument` synchronously, before a builder exists. On a model with `@UpdatedAt()` that column is set to now (UTC) unless `data` names it; `update({})` stays refused (`sets no column`) and is not turned into a write of the stamp alone. Chain a `where()`: an update without one throws `InvalidArgument` too, but that rejects when the builder is awaited. Throws `OrmException` when `data` is a `ModelBase`. |
| `destroy(pk? \| pk[])` | delete builder; update builder on a `@SoftDelete` model | `DELETE` by key, or `UPDATE ... SET DeletedAt = now` on a `@SoftDelete` model. Without a key, a builder to narrow with `where()`; executing it un-narrowed rejects with `OrmException`, a WHERE added by a query middleware does not count. Throws `OrmException` for `null` or `[]`. |
| `truncate()` | truncate builder | Clears the table. |
| `create(data)` | `Promise<model>` | `new Model(data)`, then `insert()`. |
| `getOrCreate(pk, data?)` | `Promise<model>` | Looks up by `pk` (skipped when `null`) and by every `Unique` column with its value from `data`; without `pk`, also by the key `data` carries. A `Unique` column missing from `data` rejects with `InvalidArgument`. Inserts `new Model(data)` when nothing matches. |
| `getOrNew(data?)` | `Promise<model>` | Looks up by every `Unique` or primary-key column present in `data`. Returns `new Model(data)` without saving when nothing matches; an auto-increment key in `data` is dropped. |
| `populate(relation, owner)` | select builder | Rows of one relation of `owner`. See [Relations](06-relations.md). |
| `whereExists(relation \| query, callback?)` / `whereNotExists(...)` | select builder | Filters by a related row. See [Relations](06-relations.md). |
| `transaction(callback, options?)` | `Promise<R>` | Runs `callback` in a transaction on the model's connection. See [Transactions](08-transactions.md). |
| `getModelDescriptor()` | `IModelDescriptor` | The model's descriptor. Throws `OrmException` when the class has none. |
| `getRelationDescriptor(name)` | `IRelationDescriptor` | Relation descriptor, matched case-insensitively. Throws `OrmException` when missing. |

Every builder is lazy: awaiting it executes the query. See [Query builder](05-query-builder.md).

#### Insert

1. `insert()` runs `generateClientSideKeys()` (fills `uuid` keys) and `assertAssignedKeys()` (throws when an `assigned` key is missing) on every row, before any SQL is built. A row refused there leaves every row of the call with the keys and `@Version` values it had: the keys and versions given to that row and the rows before it are taken back.
2. A `ModelBase` row is converted with `toSql()`; a plain object with `ObjectToSqlConverter`, which skips `undefined` properties. The standard serializer behind `toSql()` leaves out an `auto` key that has no value (`null`, `undefined` or `''`), so the column default generates it; SQLite's serializer leaves out only `undefined`.
3. `behaviour` maps to `orIgnore()`, `onDuplicate(<target>).update(<columns>)` or `orReplace()`. The instance `insert(InsertOrUpdate)` conflicts on the primary key when the model carries every key column, else on the one unique column it carries, else on the key; a model that carries several unique columns and not the whole key keeps the untargeted `onDuplicate()`, which names every column its connection's `tableInfo()` flags `Unique`. The static `Model.insert(row, InsertOrUpdate)` conflicts on the one unique column other than the key that the row carries, also when the row carries its key, so it upserts by a business key on every dialect; a row that carries no such column conflicts on the key (an SQLite rowid or composite key, an MSSQL model without a UNIQUE constraint included), and a row that carries several keeps the untargeted `onDuplicate()`. A model instance passed with a key keeps that key even when the conflict updated a row stored under another one; read the row back by its unique column. MySQL's `ON DUPLICATE KEY` ignores the target; on PostgreSQL and SQLite an untargeted `onDuplicate()` that names more than one column matches no constraint, and on MSSQL it matches only a row that holds every one of them, so name the target with `createQuery(Model, InsertQueryBuilder)` and `.onDuplicate('Code')`. On a conflict, `InsertOrUpdate` updates only the columns the insert writes, a written conflict-target column included, so a row found by a unique column still comes back with its key: a column the insert leaves out (an `undefined` property, a relation-managed foreign key the caller did not set while its relation is unset) keeps its stored value, and a model that writes no column but its key leaves the conflicting row as it is. A model's column that still holds the default its constructor filled in is left out too (`defaultedColumns()`): the caller set it neither in the constructor's data, `fill()`, `hydrate()` or a relation, nor by assigning another value. The default reaches a new row through VALUES and never a stored row. A property passed as `undefined` is not set (the hydrators skip it), so a partial DTO keeps the stored values of its unset fields. An assignment of the very value the default gave is not seen, nor is `detach()` of a relation whose foreign key defaults to `null`; pass such a value to the constructor or `fill()`. A model loaded from the database, refreshed with `refresh()` or made by `clone()` set every column it holds. A conflict leaves the `@CreatedAt` column as stored and, when the clause updates another column, sets the `@UpdatedAt` column to now (`DateTime.utc()`, through the column's converter, as `update()` writes it). The stamp is set whenever the clause sets a column, also to an unchanged value: an upsert cannot diff, as `update()` does. VALUES, and so a new row, holds what the model holds. The `@SoftDelete()` column stays in the clause even when it holds its default: a model that is not deleted holds `null` there and restores a soft-deleted row it hits. An upsert does not reload the row: after a conflict, columns the insert did not write keep their stored values in the database, not on the model; call `refresh()` to read them. On MySQL a conflicting row reports its key only when the update changes a value, so for a model with a single `AUTO_INCREMENT` key the clause also sets the key through `LAST_INSERT_ID()`, and an instance whose key was unset gets the key of the row it hit, with or without mysql2's default `FOUND_ROWS` client flag (a connection that turns it off through `Options.flags` counts an unchanged row as 0 in `RowsAffected`, 1 under the flag). For any other key, an instance whose key was unset may stay without it after a conflict that changed nothing; `refresh()` finds the row by its unique columns and loads the key. An array with any behaviour other than `InsertBehaviour.None` throws `OrmException`; an empty array resolves `{ RowsAffected: 0, LastInsertId: 0 }` without a query.
4. When the key is database-generated and the driver supports `RETURNING`, the insert asks for the key columns.
5. After execution, generated keys are written back onto every `ModelBase` row that has no key, from what the connection's `ServerResponseMapper.insertedKeys()` reports: by default the `RETURNING` rows, otherwise the connection package's own rule (see [Primary key strategies](02-models.md#primary-key-strategies)). Every `ModelBase` row is then re-baselined with `takeSnapshot()`.
6. A batch larger than one statement can carry is split by `InsertQueryBuilder.splitByDriverLimits()` and runs in one transaction; generated keys come back from every statement's `RETURNING`, in insert order. Without `RETURNING`, the keys of a split batch are whatever the connection package's `insertedKeys()` reports; the MySQL, MSSQL and SQLite packages report none.

### Instance members

| Member | Behaviour |
| --- | --- |
| `constructor(data?)` | Sets defaults: column `DefaultValue`, a fresh uuid for `uuid` keys and, when the model's columns come from the manifest, for `@Uuid()` columns outside the primary key (with columns read from the database the table info replaces the `@Uuid()` flag and the column stays empty; a `@Primary() @Uuid()` key stays empty under both sources), `@CreatedAt` = now, relation objects. Then calls `fill(data)`. |
| `ModelDescriptor` | The class descriptor. |
| `Container` | The DI container of the model's connection. |
| `PrimaryKeyName` | Key column names (`string[]`). |
| `PrimaryKeyValue` | A scalar for a one-column key, a tuple for a composite key. Setting it accepts a scalar, an array in key order or an object keyed by column. For a one-column key it also writes the new key into the foreign key of every loaded `@HasMany` child. |
| `valueOf()` | Returns `PrimaryKeyValue`, so `+a === +b` compares two models by key. |
| `fill(data, options?)` | Fills the model from application or request data: its columns and relations only, any other key is dropped. Skips `@Guarded()` columns and relations, and a belongs-to whose foreign key is guarded, unless `options.withGuarded` is `true` (`IFillOptions`). `withGuarded` is shallow: the models of nested relation data skip their own guarded columns. The constructor, `create()`, `getOrCreate()`, `getOrNew()` and `update(data)` call it without options. |
| `hydrate(row)` | Fills the model from a database row: columns, relations and every other key of the row ( join columns, aliases ). For database rows; never pass request data. |
| `dehydrate(options?)` / `dehydrateWithRelations(options?)` / `toJSON()` / `toSql(onlyDirty?)` | Serialize the model. See [Converters and hydration](04-converters-and-hydration.md). |
| `defaultedColumns()` | The columns that still hold the value the constructor filled in from the column default and that the caller did not set since (see [Insert](#insert)). An upsert leaves them out of its conflict clause. |
| `attach(model)` | Puts `model` into the matching relation. See [Relations](06-relations.md). |
| `insert(behaviour = InsertBehaviour.None)` | Inserts this model; back-fills a generated key; re-baselines the snapshot. Throws `OrmException` (`insert of relation <name> of <Model> needs the owner's key value (<foreign key>)`) right before its statement, before any query middleware's `beforeQueryExecution`, when a belongs-to holds a target without its join-column value, such as an unsaved owner; `save()` inserts that owner first. The version is put back then; a key the insert generated stays. A `@Recursive()` belongs-to is checked only when its raw foreign-key column holds no value; otherwise that column is what is written. |
| `update(data?)` | Fills the model from `data` with `fill()`, then writes only the changed non-key columns plus `@UpdatedAt`. Resolves `{ RowsAffected: 0, LastInsertId: 0 }` without a query when nothing changed, and when the only change is a relation-managed foreign key set to `undefined` while its relation holds no target, which is never written. A changed column set to `undefined` is written as NULL on every dialect, SQLite included. A model that was never loaded has no snapshot, so every column counts as changed and each `undefined` one is written NULL; one whose default is a server-side expression is `undefined` there. Throws `OrmException` (`update of <Model> needs its primary key value (<columns>)`) before any query when a key column is `null` or `undefined`, for example after a select without the key column; `0` and `''` are keys. Throws `update of relation <name> of <Model> needs the owner's key value (<foreign key>)` right before its statement, before any query middleware's `beforeQueryExecution`, when a belongs-to holds a target without its join-column value, and puts `@UpdatedAt` back; an update that sends no statement is not refused, and a detach through `attach(null)` still writes `NULL`. A `@Recursive()` belongs-to is checked only when its raw foreign-key column holds no value; otherwise that column is what is written. |
| `insertOrUpdate()` | `update()` when every key column holds a key that `insert()` would write as it is, otherwise `insert()`. `0` is a key, except a `0` in an `AUTO_INCREMENT` column; `''`, `null` and `undefined` are not (`insert()` generates or refuses them). |
| `save(options?)` | Persists the model and everything reachable from it in one transaction. See [Unit of work](07-unit-of-work.md). A model with a baseline but no key value throws as in `update()`; a new model without a key is inserted. |
| `destroy()` | Static `destroy()` with this model's key. Resolves `undefined` without a query when a key column is `null` or `undefined`; a key of `0` or `''` is a key and deletes its row. |
| `archive()` | Sets `@Archived` to now and writes, by key, the change set `update()` computes (the columns changed against the snapshot; every column for a model with no snapshot) plus the `@Archived` column; it never writes the `@SoftDelete` column and does not stamp `@UpdatedAt`. A `@Version` model is checked and bumped as in `update()`. Throws `OrmException` when the model has no `@Archived`, and, as `update()` does, when its key value is missing or, right before its statement, a belongs-to holds a target without its join-column value (`update of relation <name> of <Model> needs the owner's key value (<foreign key>)`); `@Archived` is put back then. A `@Recursive()` belongs-to is checked only when its raw foreign-key column holds no value; otherwise that column is what is written. |
| `fresh()` | A new instance read by key, or by `Unique` columns when the model has no key. Throws `OrmNotFoundException` when missing, `OrmException` when there is neither key nor unique column. |
| `refresh()` | Copies every column from `fresh()` onto this instance and re-baselines the snapshot. |
| `driver()` | The connection's `OrmDriver`. |
| `getFlattenRelationModels(recursive?)` | Every loaded related model as one array. |
| `IsNew`, `IsDirty`, `Snapshot`, `changeSet()`, `takeSnapshot()`, `snapshotRelation()`, `clearSnapshot()` | Dirty tracking. See [Unit of work](07-unit-of-work.md). |

### Query scopes

A scope is a reusable set of conditions you call on a builder: `Invoice.query().overdue(now)`. See [Scopes and builder extensions](16-scopes-and-builder-extensions.md).

### Helpers and fp wrappers

| Function | Behaviour |
| --- | --- |
| `getEntity(idOrEntity, Model, fresh?)` | A number loads with `Model.get()`; a model is returned as-is, or through `fresh()` when `fresh` is true. |
| `insertModel(model \| model[], behaviour?)` | Inserts; throws `NoRowsAffected` when `RowsAffected <= 0`. An array goes through static `insert()`. Both forms refuse a belongs-to target without its key, as `insert()` does. |
| `updateModel(model, data?)` | `model.update(data)`; resolves the model, also when nothing changed. |
| `insertOrUpdateModel(model)` | `model.insertOrUpdate()`; resolves the model. |
| `deleteModel(model)` | `model.destroy()`; throws `NoRowsAffected` when `RowsAffected <= 0`. |
| `_getEntity(idOrEntity, Model, fresh?)` | Returns `() => getEntity(...)`. |
| `_insert(behaviour?)` / `_update(data?)` / `_insertOrUpdate()` / `_delete()` | Return `(model) => insertModel(...)` and so on, for composing pipelines. |

### Driver and transaction helpers

For code that runs outside the model statics: migrations that need the driver a model runs on, and
stores that must refuse a write outside their transaction.

| Function | Behaviour |
| --- | --- |
| `ormConnection(name)` | The driver of connection `name`, an alias from `db.Aliases` included. |
| `modelDriver(Model)` | The driver `Model`'s queries run on; a transaction open on it is the one they join. Works inside migrations. |
| `requireModelConnection(Model, driver)` | Returns `driver` when it is `Model`'s driver; throws `NotAnOrmDriver` or `ConnectionMismatch`. |
| `requireModelTransaction(Model, driver)` | Returns `driver` when it is an `OrmDriver` with a transaction open in this async context on `Model`'s connection. Checks in this order: `NotAnOrmDriver`, `TransactionRequired`, the connection errors below, `ConnectionMismatch`. |

`ormConnection`, `modelDriver` and the functions built on them throw `OrmNotResolved` before an Orm created
its connections and `OrmConnectionMissing` (with `connection`) when no connection or alias has the name.

### Types and results

| Type | Meaning |
| --- | --- |
| `IUpdateResult` | `{ RowsAffected, LastInsertId }`. |
| `IInsertResult` | `IUpdateResult` plus `Returning`: rows the dialect echoed back, empty when unsupported. `LastInsertId` is `0` for `uuid` and `assigned` keys. |
| `InsertBehaviour` | `None`, `InsertOrIgnore`, `InsertOrUpdate`, `InsertOrReplace`. |
| `IModelStatic` | Constructor type of a model class with its static API; used for relation targets. |
| `IModelBase` | The instance contract `ModelBase` implements. |
| `QueryScope` | Marker base class for scope classes. |
| `ModelData<T>` | Data properties of `T`: no functions, no relations, no `PrimaryKeyValue`, `PrimaryKeyName`, `ModelDescriptor`, `Container`. The return type of `dehydrate()`. |
| `ModelDataWithRelationData<T>` | `ModelData<T>` plus each relation as its target's data. The return type of `dehydrateWithRelations()`. |
| `ModelDataWithRelationDataSearchable<T>` | As above, a single relation may also be a key number. Used by object-form `where()`. |
| `PartialModel<T>` | Every property optional; a `SingleRelation<X>` property typed as `X`. |
| `PartialArray<T>` | Every property as a value or an array of values. |
| `PickRelations<T>` | Only the relation properties, each unboxed to its target type. |
| `WhereFunction<T>` | `(this: IWhereBuilder<T>) => void`, a grouped condition. |

### Exceptions

| Exception | Thrown by |
| --- | --- |
| `OrmException` | Invalid use: a missing descriptor or relation, `destroy()` executed without keys or `where()`, `newest()` without `@CreatedAt`, `archive()` without `@Archived`, an array insert with a behaviour. Driver errors carry `driver`, `query`, `bindings` and `inner`. |
| `OrmNotFoundException` | `getOrFail()`, `fresh()`, `refresh()` and any builder's `firstOrFail()` when no row matches. Extends `OrmException`. |
| `NoRowsAffected` | `insertModel()`, `deleteModel()` and the `_insert()` / `_delete()` wrappers when the statement changed no row. Extends `OrmException`. |
| `UniqueViolation` | Any statement that breaks a primary key or unique constraint, on every driver. Extends `ResourceDuplicated` from `@spinajs/exceptions`, not `OrmException`. Carries `table`, `constraint` and `columns` when the driver reports them, and the native error as `inner`; its message is the native message. |
| `ConstraintViolation` | A NOT NULL, CHECK or FOREIGN KEY failure. Extends `OrmException`. `kind` is `'not_null'`, `'check'`, `'foreign_key'` or `'other'`; `table`, `constraint`, `columns` and `inner` as for `UniqueViolation`. |
| `DataException` | A value the database refused: SQLSTATE class 22 on postgres, PGlite and mysql (out of range, invalid text representation, invalid encoding), MySQL's `ER_WRONG_VALUE` (1525, an incorrect value such as a datetime outside the column's range), SQL Server's conversion, overflow and truncation errors. The sqlite driver never throws it. Extends `OrmException`; `inner` is the native error. Its message names the code only, not the native message, which quotes the refused value. `paginate()` reports it as `InvalidCursor` when the request carried a cursor and the database refuses the cursor's predicate on its own as well. |
| `OrmNotResolved` | `ormConnection()`, `modelDriver()`, the helpers built on them and `createQuery()` (so the model statics) before an Orm created its connections. Extends `OrmException`. |
| `OrmConnectionMissing` | The same helpers, and the model statics, when no connection or `db.Aliases` entry has the name; `connection` holds it. Extends `OrmException`. |
| `NotAnOrmDriver`, `TransactionRequired`, `ConnectionMismatch` | `requireModelConnection()` / `requireModelTransaction()`. `ConnectionMismatch` carries `table`, `expected` (the model's connection) and `actual` (the given driver's). All extend `OrmException`. |

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `QueryScope` | Per-model builder extensions | none | Set `public static readonly _queryScopes` on the model. See [Scopes and builder extensions](16-scopes-and-builder-extensions.md). |
| `MODEL_STATIC_MIXINS` | The static API bound onto each model | the exported object | Not replaceable per model; `Orm` binds it as-is. |
| `ServerResponseMapper` | Reads the driver's insert response into `RowsAffected`, `LastInsertId`, `Returning`, and reports the keys of the inserted rows (`insertedKeys`) | registered by each driver | See [Architecture](12-architecture.md). |

## Important behaviour

- Static methods exist only after `Orm.resolve()` reaches `applyModelMixins()`. A migration's `data()` uses them: it runs after the models its run touched were re-read. See [Migrations](10-migrations.md).
- A service that queries models injects the `Orm` (`@Autoinject(Orm)`); resolving the service then resolves the `Orm` first.
- Construct a model after `Orm` has resolved. `fill()` resolves the connection's container and throws `model <Name> have invalid connection ...` when it cannot.
- `fill(data)`, and so `new Model(data)`, `Model.create(data)`, `getOrCreate()`, `getOrNew()` and `update(data)`, take only the model's columns and relations. Any other key is dropped silently: a class property that is no column, a setter the class declares, a method, `constructor`, `__proto__`, `PrimaryKeyValue`, the model's own state such as `__snapshot__`. Assign non-column state after construction.
- A model that declares its own `fill` method overrides `ModelBase.fill()`; the constructor calls it for the initial data.
- `hydrate(row)` is for database rows and assigns every key of the row. Never pass request data to it; call `fill()`.
- `get()`, `first()`, `last()`, `newest()` and `oldest()` resolve `undefined` when nothing matches, although their return type is the model.
- Static `insert()` is `async`: it returns a promise, not the `InsertQueryBuilder` its type declares. Pass everything through `data` and `behaviour`.
- Static `update(data)` converts `data` through the column converters when it is called, so a value its converter refuses (a `@DateTime` string that is neither ISO 8601 nor SQL format) throws `InvalidArgument` synchronously, before the `where()` is chained.
- `insertOrUpdate()` decides by the key, not by whether the row exists: a key with no row updates nothing (`RowsAffected: 0`). A `uuid` key is filled at construction, so these models always take the `update()` path. A `@Primary() @Uuid()` key is empty after construction under both column sources.
- `getOrCreate(pk, data)` uses `pk` only for the lookup. The new model gets its key from `data` or from the database.
- `getOrNew(data)` with no key or `Unique` column in `data`, and `getOrCreate(null, data)` on a model without `Unique` columns and without the key in `data`, add no condition and return the first row of the table.
- `findOrFail()` throws a plain `Error`, not `OrmNotFoundException`.
- Select builders of a `@SoftDelete` model filter `DeletedAt IS NULL`, and of an `@Archived` model `ArchivedAt IS NULL`, when the column is in the reflected table. The filters are ANDed with the query's conditions as one group, so a top-level `orWhere()` or raw `OR` does not return deleted or archived rows; raw text is grouped whenever an `OR` in it cannot be ruled out (a comment or a backslash included). `withDeleted()` and `withArchived()` remove the filter, not a `whereNull()` the query wrote itself. Delete builders are not archive-filtered. Update and delete builders carry neither filter: a bulk `update().orWhere()` also rewrites soft-deleted rows.
- `refresh()` copies columns only; loaded relations keep their values.
- `exists()` is declared on `ModelBase` without a parameter; the bound method reads `pk`. Call it through `IModelStatic` or a cast.
- The static `driver()` is bound at runtime but not declared on `ModelBase`. Use the instance `driver()` or `getModelDescriptor().Driver`.

## Best practices

- Use `getOrFail()` in request handlers: `OrmNotFoundException` maps to a 404 in one place instead of a `null` check per call.
- Use `save()` for new models with client-generated keys and for model graphs; keep `insert()` / `update()` for one known-new or known-loaded row.
- Pass `InsertBehaviour.InsertOrIgnore` for idempotent seeding in migration `data()` hooks.
- Read `count()` instead of loading rows and taking `.length`.

## Patterns and antipatterns

```ts
// Don't: static insert() returns a promise at runtime; orIgnore() is not a function on it
await Invoice.insert(row).orIgnore();

// Do
await Invoice.insert(row, InsertBehaviour.InsertOrIgnore);
```

```ts
// Don't: Payment has a uuid key, filled at construction, so this issues an UPDATE that matches no row
const payment = new Payment({ Amount: 120 });
await payment.insertOrUpdate();

// Do: save() classifies the model as new by its missing snapshot, not by its key
await payment.save();
```

```ts
// Don't: destroy() without keys refuses to run un-narrowed and rejects with OrmException
await Invoice.destroy();

// Do: narrow it, or clear the table on purpose
await Invoice.destroy().where('Status', 'draft');
await Invoice.truncate();
```

```ts
// Don't: static update() rejects a model instance
await Invoice.update(invoice).where('Id', invoice.Id);

// Do: the instance method writes only the changed columns
invoice.Status = 'paid';
await invoice.update();
```

## Examples

### Issue, pay and void invoices

```ts sample
import { Connection, CreatedAt, DateTime as DateTimeColumn, InsertBehaviour, Model, ModelBase, OrmNotFoundException, Primary } from '@spinajs/orm';
import { DateTime } from 'luxon';

@Connection('default')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public CustomerId: number;

  public Number: string;

  public Status: string;

  @DateTimeColumn()
  public DueAt: DateTime;

  @CreatedAt()
  public CreatedAt: DateTime;
}

export async function issueInvoice(customerId: number, number: string): Promise<Invoice> {
  return await Invoice.create({
    CustomerId: customerId,
    Number: number,
    Status: 'unpaid',
    DueAt: DateTime.now().plus({ days: 14 }),
  });
}

export async function importInvoiceNumbers(customerId: number, numbers: string[]): Promise<void> {
  for (const number of numbers) {
    // a unique index on Number makes a re-run skip rows already imported
    await Invoice.insert({ CustomerId: customerId, Number: number, Status: 'unpaid', DueAt: DateTime.now() }, InsertBehaviour.InsertOrIgnore);
  }
}

export async function payInvoice(id: number): Promise<Invoice | null> {
  try {
    const invoice = await Invoice.getOrFail(id);
    await invoice.update({ Status: 'paid' });
    return invoice;
  } catch (err) {
    if (err instanceof OrmNotFoundException) {
      return null;
    }
    throw err;
  }
}

export async function voidCustomerInvoices(customerId: number): Promise<number> {
  const result = await Invoice.update({ Status: 'void' }).where('CustomerId', customerId).where('Status', 'unpaid');
  return result.RowsAffected;
}

export async function unpaidCount(): Promise<number> {
  return await Invoice.count((q) => q.where('Status', 'unpaid'));
}

export async function invoicePage(page: number): Promise<Invoice[]> {
  return await Invoice.all(page, 25);
}
```

### Compose writes with the fp wrappers

```ts sample
import { _getEntity, _update, Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('tickets')
export class Ticket extends ModelBase<Ticket> {
  @Primary()
  public Id: number;

  public Status: string;
}

export async function closeTicket(id: number): Promise<Ticket> {
  const ticket = await _getEntity(id, Ticket)();
  return await _update<Ticket>({ Status: 'closed' })(ticket);
}
```

## Migration

### Constraint errors are `UniqueViolation` and `ConstraintViolation` on every driver

A duplicate key rejects with `UniqueViolation`, which extends `ResourceDuplicated` and **not** `OrmException`. A NOT NULL, CHECK or foreign key failure rejects with `ConstraintViolation` and its `kind`. A `catch` that tests for `OrmException` does not see a duplicate.

```ts
// Before: a duplicate on PostgreSQL, MySQL or MSSQL arrived as OrmException
try {
  await Invoice.insert({ Number: number, CustomerId: customerId });
} catch (err) {
  if (err instanceof OrmException) return null;
  throw err;
}

// After
try {
  await Invoice.insert({ Number: number, CustomerId: customerId });
} catch (err) {
  if (err instanceof UniqueViolation) return null;
  if (err instanceof ConstraintViolation && err.kind === 'foreign_key') throw new UnknownCustomer(customerId);
  throw err;
}
```

### Static `update(data)` converts values

`Model.update(data)` runs each value through its column converter, as `insert()` does. Pass the JS value, not the database form: a string you serialized for a `@Json` column is serialized again. See [Converters and hydration](04-converters-and-hydration.md#migration).

### Static `update(data)` stamps `@UpdatedAt`

`Model.update(data)` on a model with `@UpdatedAt()` sets that column to now (UTC) in every row it matches, as an instance `update()` and an upsert do; 3.x left it as it was. Pass the column in `data` to keep or set your own value (`{ Name: 'x', UpdatedAt: row.UpdatedAt }`), or write with `connection.update()` on the table to bypass the model.

### `deleteFrom()` is removed; `destroy()` without keys builds the delete

`Model.destroy()` with no argument returns the builder `deleteFrom(Model)` returned, under `requireWhere()`. It no longer throws synchronously: an un-narrowed one rejects with `OrmException` when awaited. On a `@SoftDelete` model it soft-deletes, where `deleteFrom()` deleted the rows.

```ts
// Before
import { deleteFrom } from '@spinajs/orm';
await deleteFrom(Session).where('ExpiresAt', '<', now);

// After
await Session.destroy().where('ExpiresAt', '<', now);

// After, hard delete of a @SoftDelete model
await modelDriver(Session).del().from(extractModelDescriptor(Session).TableName).where('ExpiresAt', '<', now);
```

### `count()` is a number

`Model.count()` and `selectCount()` resolve with a `number` on every driver, PostgreSQL included. A strict comparison with a string (`count === '0'`) never matches.

```ts
// Before
const unpaid = parseInt((await Invoice.count((q) => q.where('Status', 'unpaid'))) as unknown as string, 10);

// After
const unpaid = await Invoice.count((q) => q.where('Status', 'unpaid'));
```

### `ormReady()` is removed

A service that queries models injects the `Orm`, so resolving the service resolves the `Orm` first. Before that, `ormConnection()`, `modelDriver()` and the statics throw `OrmNotResolved` (`the Orm has not created its connections yet; inject or resolve the Orm first`). A class built with `new` cannot inject: the app resolves the `Orm` before its first query.

```ts
// Before
export class InvoiceStore {
  public async unpaid(): Promise<Invoice[]> {
    await ormReady();
    return await Invoice.where('Status', 'unpaid');
  }
}

// After
export class InvoiceStore {
  // never read: injecting it resolves the Orm before the first query
  @Autoinject(Orm)
  protected Orm: Orm;

  public async unpaid(): Promise<Invoice[]> {
    return await Invoice.where('Status', 'unpaid');
  }
}
```

## Related

- [Models](02-models.md): the decorators that declare keys, timestamps, soft delete and archiving.
- [Converters and hydration](04-converters-and-hydration.md): what `hydrate()`, `dehydrate()` and `toSql()` do with each value.
- [Query builder](05-query-builder.md): every builder method the static API returns.
- [Relations](06-relations.md): `attach()`, `populate()` and `whereExists()`.
- [Unit of work](07-unit-of-work.md): `save()`, snapshots and dirty tracking.
- [Transactions](08-transactions.md): `Model.transaction()`.
- [`@spinajs/orm-http`](../orm-http/README.md): loads models from route arguments with `get` / `getOrFail` semantics.
