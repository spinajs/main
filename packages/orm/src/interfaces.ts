import type { JoinMethod, Op, SqlOperator } from './enums.js';
/* eslint-disable prettier/prettier */
import type { QueryBuilder } from './builders/base.js';
import type { RawQuery } from './builders/raw.js';
import type { SortOrder } from './enums.js';
import type { ConcatExpression, IQueryStatement, OuterColumn, PolicyFilter, Wrap } from './statements.js';
import type { ModelData, ModelDataWithRelationData, ModelDataWithRelationDataSearchable, PartialArray, PickRelations, Unbox, WhereFunction } from './types.js';
import type { IOrmRelation } from './relations.js';
import type { OrmDriver } from './driver.js';
import type { BuilderContext } from './builder-context.js';
import type { IQueryTarget } from './query-target.js';
import { NewInstance, Singleton } from '@spinajs/di';
import type { Class, Constructor, IContainer } from '@spinajs/di';
import type { ModelBase } from './model.js';
import { MethodNotImplemented } from '@spinajs/exceptions';
import { columnToDb } from './column-values.js';
import type { InsertQueryBuilder } from './builders/insert.js';
import { insertDescriptor, returningRowKeys } from './inserted-keys.js';
import { pkColumns } from './primary-keys.js';
import type { Relation } from './relation-objects.js';
import type { Lazy } from '@spinajs/util';
import type { AggregateValue, ColumnName, ColumnRef, DeclaredColumn, LiteralColumn, ColumnTypeOf, Head, MinMaxValue, StrictAliasNarrowed, Narrowed, PickColumns, PopulateName, PopulatePath, PopulateTree, Project, RelationTarget, Reproject, SourceRow, StrictNarrowed, WhereCatchAllColumn, WhereColumn, WhereOperator, WhereValue, WithPopulated } from './typing.js';
// imported, deliberately NOT re-exported: `index.ts` does `export *` on both this file and
// `resilience.js`, and exporting the same name from both is an ambiguous re-export.
import type { IConnectionResilienceOptions } from './resilience.js';
// Type-only: `snapshot.ts` imports IModelDescriptor from here, so a value import would close
// the cycle. Keep this import type-only.
import type { IModelChange, IModelSnapshot } from './snapshot.js';
import type { ColumnSqlSpec, ModelIndex } from '@spinajs/manifest';

export enum QueryContext {
  Insert,
  Select,
  Update,
  Delete,
  Schema,
  Transaction,

  // Insert or UPDATE
  Upsert,

  /** INSERT that carries a RETURNING clause and therefore resolves with rows, not a status packet. */
  InsertReturning,
}

export enum ColumnAlterationType {
  Add,
  Modify,
  Rename,
}

export interface ISupportedFeature {
  /**
   * DB events support
   * To execute tasks accoriding to schedule in DB.
   */
  events: boolean;

  /** Can this dialect echo inserted rows back via RETURNING / OUTPUT on a plain INSERT? */
  insertReturning: boolean;

  /** Can two outermost transactions be open at once? `false` makes `OrmDriver.transaction()` queue them. Unset means true. */
  concurrentTransactions?: boolean;

  /** Has a JSON column type of its own, rather than storing `json()` columns as text. Unset reads as false. */
  nativeJson?: boolean;

  /** `executeStream` reads from a server-side cursor. Unset reads as false: `stream()` then pages by keyset. */
  streaming?: boolean;

  /** Its `OnDuplicateQueryCompiler` honours `whenSame()`. Unset reads as false. */
  upsertGuard?: boolean;
  /** Sends `SessionSettings` as transaction-local settings when a transaction begins. Unset reads as false. */
  sessionSettings?: boolean;

  /** `schema().tableIndexes()` reads the indexes of a table. Unset reads as false. */
  tableIndexes?: boolean;

  /** `schema().tableForeignKeys()` reads the foreign keys of a table. Unset reads as false. */
  tableForeignKeys?: boolean;

  /** `schema().foreignKeysEnforced()` tells whether the connection that runs migrations enforces foreign keys. Unset reads as false. */
  foreignKeyEnforcement?: boolean;
}

export interface IRelation<R extends ModelBase<R>, O extends ModelBase<O>> extends Array<R> {
  TargetModelDescriptor: IModelDescriptor | null;

  /**
   * Indicates if data was fetched  from db
   */
  Populated: boolean;

  /**
   * Removes all members matching the predicate. In-memory only — the database changes on the
   * next `sync()` ( orphan delete ) or `save()` ( orphan policy ).
   *
   * @param compare - predicate selecting members to remove
   */
  remove(compare: (a: R) => boolean): R[];

  /**
   * Removes the given model or models, matched by primary key ( an unsaved model, having no
   * key, is matched by reference ). In-memory only — persist with `sync()` / `save()`.
   *
   * @param obj - data to remove
   */
  remove(obj: R | R[]): R[];

  /**
   * Delete all objects from relation ( alias for empty )
   */
  clear(): Promise<void>;

  /**
   * Clears relation data
   */
  empty(): void;

  /**
   * Synchronize relation data with db
   * NOTE: it removes data from db that are not in relation
   *
   * @param callback - applied, with the builder as `this`, to every update and delete statement the call builds itself
   *        ( the orphan delete or soft-delete stamp ), before it runs; not to the select of existing links or the inserts
   */
  sync(callback?: (this: IRelationSyncStatement) => void): Promise<void>;

  /**
   * Calculates the intersection between this relation and the provided dataset. Pure
   * computation — apply it with `set()` and persist with `sync()` / `save()`.
   *
   * @param dataset - dataset to compare
   * @param callback - function to compare models, if not set it is compared by primary key value
   */
  intersection(dataset: R[], callback?: (a: R, b: R) => boolean): R[];

  /**
   * Adds the dataset's members to this relation, skipping members already present ( compared
   * by primary key, or by the callback ). In-memory only — persist with `sync()` / `save()`.
   *
   * @param dataset - data to add
   * @param callback - function to compare models, if not set it is compared by primary key value
   */
  union(dataset: R[], callback?: (a: R, b: R) => boolean): void;

  /**
   * Calculates the symmetric difference between this relation and the dataset. Pure
   * computation — apply it with `set()` and persist with `sync()` / `save()`.
   *
   * @param dataset - data to compare
   * @param callback - function to compare objects, if none provided - primary key value is used
   */
  diff(dataset: R[], callback?: (a: R, b: R) => boolean): R[];

  /**
   * Clears the relation and replaces its members with the new dataset. In-memory only —
   * persist with `sync()` / `update()` / `save()`.
   *
   * @param obj - replacement data, or a closure receiving current members and primary key columns
   */
  set(obj: R[] | ((data: R[], pKey: string[]) => R[])): void;

  /**
   * Populates this relation ( loads all data related to owner of this relation)
   */
  populate(callback?: (this: ISelectQueryBuilder<R[]>) => void): Promise<void>;
}

export interface DbServerResponse {
  RowsAffected: number;
  LastInsertId: number;
  Returning: any[];
}

/**
 * Normalizes a driver's raw insert response into {@link DbServerResponse}.
 *
 * Every driver MUST register an implementation against this token in its container — the
 * shape of an insert response is dialect-specific and there is no meaningful default.
 * Declared as a concrete class that throws rather than as an abstract method, so a container
 * missing the registration reports which contract was not implemented instead of dying with
 * `read is not a function` several frames deep inside a result middleware.
 */
export class ServerResponseMapper {
  /**
   * Normalizes a driver's raw insert response.
   *
   * @param response - whatever the driver's executeOnDb resolved with
   * @param pkNames - primary key column names, used to read a key out of RETURNING rows
   */
  public read(_response: any, _pkNames?: string[]): DbServerResponse {
    throw new MethodNotImplemented(`no ServerResponseMapper is registered for this connection. Every driver must register one: container.register(MyMapper).as(ServerResponseMapper)`);
  }

  /**
   * The primary key of every row this insert wrote, in insert order, as one object per row
   * (primary key column name -> value); undefined when this dialect cannot tell.
   *
   * All or nothing: one entry per row of `insert.Values`, never a partial list. By default the
   * keys {@link returnedKeys} gives; a connection package whose dialect reports keys another way
   * overrides it.
   *
   * @param response - whatever the driver's executeOnDb resolved with, as {@link read} takes it
   * @param insert - the executed insert; one without a model has no known keys
   */
  public insertedKeys(response: unknown, insert: InsertQueryBuilder): Array<Record<string, unknown>> | undefined {
    return this.returnedKeys(response, insert);
  }

  /** The keys in the RETURNING rows of this insert, when there is one whole key per inserted row. */
  protected returnedKeys(response: unknown, insert: InsertQueryBuilder): Array<Record<string, unknown>> | undefined {
    const descriptor = insertDescriptor(insert);
    if (!descriptor) return undefined;
    const pk = pkColumns(descriptor);
    return returningRowKeys(this.read(response, pk), insert.Values.length, pk);
  }
}

export abstract class DefaultValueBuilder<T> {
  public Query: RawQuery;
  public Value: string | number;

  /**
   * fills by default with current date
   */
  public abstract date(): T;

  /**
   * fills by default with current datetime
   */
  public abstract dateTime(): T;

  /**
   * Fills column with default value
   *
   * @param val - value to fill
   */
  public abstract value(val: string | number): T;

  /**
   * Fills column with result of query provided
   *
   * @param query - raw query instance
   */
  public abstract raw(query: RawQuery): T;
}

export enum InsertBehaviour {
  /**
   * Ignores if primary key exists in db
   */
  InsertOrIgnore,

  /**
   * Updates entry if pk exists
   */
  InsertOrUpdate,

  /**
   * Replaces entry if pk exists
   */
  InsertOrReplace,

  None,
}

/**
 * Foreign key referential actions
 */
export enum ReferentialAction {
  Cascade = 'CASCADE',
  SetNull = 'SET NULL',
  Restrict = 'RESTRICT',
  NoAction = 'NO ACTION',
  SetDefault = 'SET DEFAULT',
}

/**
 * Transaction mode when migration DB
 */
export enum MigrationTransactionMode {
  /**
   * Migration is run whithout transaction
   */
  None,

  /**
   * On transaction for one migration - every migration has its own
   */
  PerMigration,

  /**
   * One transaction wraps the whole per-connection run. Migrations with
   * `transaction = false` run outside it, splitting the run into segments.
   */
  PerRun,
}

/**
 * Connection pool sizing and timeouts.
 */
export interface IPoolOptions {
  /**
   * Connections kept open when idle. Default 0.
   */
  Min?: number;

  /**
   * Maximum concurrent connections. Default 10. Overrides the deprecated PoolLimit.
   *
   * SQLite: writes always serialize on one handle — SQLite serializes writers at the file level,
   * so extra writer handles only produce SQLITE_BUSY. `Max` sizes a pool of READ-ONLY handles
   * instead ( `Max - 1` of them ) so concurrent SELECTs stop queueing behind each other. Ignored
   * for `:memory:` and anonymous temporary databases, where each handle would open its own
   * private database.
   */
  Max?: number;

  /**
   * Milliseconds an idle connection is kept before being closed. Default 30000.
   */
  IdleTimeout?: number;

  /**
   * Milliseconds to wait for a free connection before failing. Default 10000.
   */
  AcquireTimeout?: number;
}

/** `db.Models.Source`: `'manifest'` takes model columns from `app.manifest.json` in `system.manifest.mode = 'require'` (D9). */
export type ModelColumnSource = 'database' | 'manifest';

/**
 * Configuration options to set in configuration file and used in OrmDriver
 */
export interface IDriverOptions {
  /**
   * Max connections limit.
   *
   * @deprecated use `Pool.Max`. Still honoured when `Pool.Max` is absent.
   */
  PoolLimit?: number;

  /**
   * Connection pool sizing and timeouts.
   */
  Pool?: IPoolOptions;

  /**
   * Reconnect and health-check behaviour.
   */
  Resilience?: IConnectionResilienceOptions;

  /**
   * Database name associated with this connection
   */
  Database?: string;

  /**
   * Names the database server this connection reaches. Connections with the same value are one
   * server under one login: a `save()` rooted on one of them writes the others' rows through its
   * own transaction, each table qualified with its connection's `Database`. Unset, the
   * connection never shares a transaction.
   */
  SharedServer?: string;

  /**
   * Read-only copies of this connection. Each entry is merged over these options ( `Options` as a whole ) and opened
   * as its own driver. Model selects go to a healthy replica, in turn, unless they must see the primary.
   */
  Replicas?: Array<Partial<IDriverOptions>>;

  /** Where model selects go while replicas exist. Default `replica`. */
  ReadPreference?: 'primary' | 'replica';

  /**
   * `context` (default): once a read-your-writes scope wrote through this connection, the scope's selects read the
   * primary. `off`: they keep reading replicas.
   */
  StickyPrimary?: 'context' | 'off';

  /**
   * User associatet with this connection
   */
  User?: string;

  /**
   * Password to database
   */
  Password?: string;

  /**
   * DB Host
   */
  Host?: string;

  /**
   * Connection port
   */
  Port?: number;

  /**
   * Connection encoding eg. utf-8
   */
  Encoding?: string;

  /**
   * Session time zone of the connection's datetimes: `UTC` ( default ) or an offset such as `+02:00` is set on
   * every session, `SYSTEM` keeps the server's zone and expects the node process to run in the same one. Read by
   * `@spinajs/orm-mysql`.
   */
  TimeZone?: string;

  /**
   * Database filename eg. for Sqlite driver
   */
  Filename?: string;

  /**
   * SQLite only. Enforces foreign keys ( `PRAGMA foreign_keys = ON` ) on the writer handle before any statement
   * can use it, on every connect and reconnect. Default `false`.
   */
  ForeignKeys?: boolean;

  /**
   * Driver name eg. mysql, sqlite, mssql etc.
   */
  Driver: string;

  /**
   * Connection name for identification
   */
  Name: string;

  /**
   * Additional driver-specific options
   */
  Options?: any;

  /**
   * If this is set, database connection will be made by ssh tunnel
   */
  SSH?: {
    // ssh host
    Host: string;
    Port: number;

    // path to private key for ssh connection
    PrivateKey: string;
    User: string;
  };

  Migration?: {
    /** What the boot guard does with pending or failed migrations on this connection; overrides db.MigrationCheck. Default 'fail'. */
    Check?: 'fail' | 'warn' | 'off';

    /**
     * Migration table name, if not set default is spinajs_migration
     */
    Table?: string;

    /**
     * DI token of an OrmMigrationService implementation used for this
     * connection. Absent = built-in DefaultMigrationService.
     */
    Service?: string;

    /**
     * Migration transaction options
     */
    Transaction?: {
      /**
       * How to run migration - with or without transaction
       */
      Mode?: MigrationTransactionMode;
    };

    /**
     * Concurrency guard for migration runs.
     */
    Lock?: {
      /**
       * Default true.
       */
      Enabled?: boolean;

      /**
       * Ms to wait for the lock before failing. Default 30_000. A session lock ( postgres, mysql,
       * mssql ) that finds a crashed run's lock-table row unrefreshed waits for it up to 10.5 s past
       * this, so a shorter value still takes that row over. Against a live holder that still refreshes
       * its row it fails at that holder's next refresh, up to 5 s past this.
       */
      Timeout?: number;

      /**
       * Ms after which a lock-table row counts as stale and is stolen. Default 600_000. The holder
       * refreshes its row every StaleAfter / 3, so only a dead holder goes stale. A row written under
       * a session lock is taken over by the next holder of that lock once it goes 10 s unrefreshed,
       * whatever its age. A session lock also takes its intervals from this: it refreshes its row
       * every min(StaleAfter / 3, 5 s) and queries its session every min(StaleAfter / 3, 30 s).
       */
      StaleAfter?: number;

      /**
       * 'table' forces the lock-table row even where the driver offers an advisory lock: PgBouncer
       * transaction pooling does not keep a session. Default 'auto', the driver's `MigrationLock`.
       */
      Mode?: 'auto' | 'table';
    };
  };

  /**
   * When building queries with auto generated tables & fields
   * we wrap them in special caharacter eg. $
   * Different sql engines allows different characters,
   * SQLITE & MYSQL allow to use $ in queries, but MSSQL its special characted used to create pseudocolumn
   *
   * Example: SELECT $users$.Name FROM users as $users$
   */
  AliasSeparator?: string;

  /**
   * Is this connection default. Later can be referenced under 'default' name
   * eg. @Connection('default')
   */
  DefaultConnection?: boolean;
}

/** How long a connection added with `Orm.addConnection()` lives. */
export interface IRuntimeConnectionLifetime {
  /** Close the pool after this long without a statement or an open transaction; the next statement opens it again. Unset: it stays open. */
  idleCloseMs?: number;

  /**
   * When this connection is added, at most this many of the run-time connections added with `maxOpen` stay registered:
   * the least recently used idle ones are removed first, and with none idle the call throws `RuntimeConnectionLimit`.
   * Unset: no limit, and this connection is neither counted nor removed for another one's limit.
   */
  maxOpen?: number;

  /** Awaited before each open; its result is merged into the options. A rejection fails the statement that needed the connection. */
  prepare?: (options: IDriverOptions) => Promise<IDriverOptions>;
}

/**
 * Options a migration may declare alongside its connection.
 */
export interface IMigrationOptions {
  /**
   * Environment this migration belongs to, eg. `local`. Absent means every environment.
   *
   * This is the declaration for migrations registered by IMPORT, where no file path is in play -
   * a package re-exporting its migrations from `index.ts`. For migrations discovered from disk the
   * filename suffix says the same thing, and the two must agree.
   */
  Env?: string;

  /**
   * The migration creates tables that exist once per placement of its connection (a schema per tenant): a run on the
   * connection skips it, and a run that names a placement connection applies it there. See `IMigrationUpOptions.placement`.
   */
  PerPlacement?: boolean;
}

export interface IMigrationDescriptor {
  /**
   * Whitch connection migration will be executed
   */
  Connection: string;

  /**
   * Environment this migration belongs to - see IMigrationOptions.Env
   */
  Env?: string;

  /** Set by `@Migration(connection, { PerPlacement: true })` - see IMigrationOptions.PerPlacement */
  PerPlacement?: boolean;

  /**
   * Absolute path of the file `@Migration()` was applied in, captured off the V8 stack at
   * decoration time. Best-effort: `undefined` under a bundler that mangles paths, in which case
   * `Env` above is the only env signal the migration has.
   */
  SourceFile?: string;
}

export interface IValueConverterDescriptor {
  Class: Constructor<ValueConverter>;
  Options?: any;
}

/**
 * Describes model, used internally
 */
/**
 * How a primary key column gets its value.
 * - `auto`     — the database assigns it ( identity / auto-increment column ). Default.
 * - `uuid`     — generated client-side immediately before insert, so the value is known
 *                without a round-trip.
 * - `assigned` — the caller supplies it; inserting without one is an error.
 */
export type PrimaryKeyGeneration = 'auto' | 'uuid' | 'assigned';

export interface IPrimaryKeyOptions {
  generated?: PrimaryKeyGeneration;
}

/** `@Model` options. `columns: 'exhaustive'`: the model declares every column of its table, so tooling may drop the others (D19). */
export interface ModelOptions {
  columns?: 'partial' | 'exhaustive';
}

/** What `@Column` states about a column: the manifest's `ColumnSqlSpec` without the analyzer's `inferred`. */
export type ColumnSpec = Partial<Omit<ColumnSqlSpec, 'inferred'>>;

export interface IModelDescriptor {
  /**
   * Primary key column names, in declaration order. Empty when the model has no @Primary().
   * A single-column key is a one-element array and must compile to exactly the SQL it did
   * when this field was a plain string.
   */
  PrimaryKey: string[];

  /**
   * Generation strategy per primary key column, keyed by column name. Absent means `auto`.
   *
   * A Map rather than an array because `extractModelDescriptorInherited`'s merger has a
   * dedicated `_.isMap` branch that merges cleanly, unlike the array branch which
   * concatenates ( the duplication trap fixed in Task 3 ).
   */
  PrimaryKeyGeneration: Map<string, PrimaryKeyGeneration>;

  /**
   * Connection name, must be avaible in db config
   */
  Connection: string | null;

  /**
   * Table name in database for this model
   */
  TableName: string;

  /**
   * Optional, describes timestamps in model
   */
  Timestamps: IModelTimestampDescriptor;

  /**
   * Optional, describes soft delete
   */
  SoftDelete: IModelSoftDeleteDescriptor;

  /**
   * Optional, is archive mode enabled
   */
  Archived: IModelArchivedDescriptor;

  /** The `@Version()` column: writes through the model match only the row at the version the model carries. */
  VersionColumn?: string;

  /**
   * Column  / fields list in model
   */
  Columns: IColumnDescriptor[];

  /**
   * Set by `Orm.reloadTableInfo()`: the table was missing and `Columns` holds the declared columns only, so a write
   * whose column list comes from them is refused. Cleared when a read finds the table.
   */
  TableMissing?: boolean;

  /**
   * Converters attached to fields
   */
  Converters: Map<string, IValueConverterDescriptor>;

  /**
   * List of unique columns ( UNIQUE constraint )
   */
  JunctionModelProperties: IJunctionProperty[];

  /**
   * List of relations in model
   */
  Relations: Map<string, IRelationDescriptor>;

  /** Name of model */
  Name: string;

  /**
   * Model discrimination map that  allows to create different models based on db field value
   */
  DiscriminationMap: IDiscriminationMap;

  /**
   * Orm driver that this model
   */
  Driver: OrmDriver | null;

  /**
   * Json schema for validation
   */
  Schema: any;

  /**
   * Json schema of what a SELECT of this model hands back: hidden columns removed, no
   * `required`, driver-specific types applied. Built next to `Schema` at model load.
   *
   * Optional so that a descriptor assembled by hand ( tests, tooling ) still type-checks;
   * absent means "not built yet" and readers fall back to `Schema`.
   */
  ResponseSchema?: any;

  /**
   * Property names the model never dehydrates, declared with `@Hidden()`. Written by the
   * decorator at class-definition time, so it is readable before - and without - any database
   * connection, which is what lets the response schema and the generated API documentation be
   * built off a model class alone.
   *
   * Holds relation names as well as column names.
   */
  Hidden: string[];

  /** Columns and relations `fill()` does not take unless called with `{ withGuarded: true }`; declared with `@Guarded()`. */
  Guarded: string[];

  /** Columns a request may sort by, declared with `@Sortable()`. */
  Sortable: string[];

  /** `@Column` specs by property. Schema tooling reads them; queries and hydration do not. */
  ColumnSpecs?: Map<string, ColumnSpec>;

  /** `@Index` declarations, keyed by name or by the comma-joined column list. */
  Indexes?: Map<string, ModelIndex>;

  /** From `@Model(table, { columns })`; absent means `'partial'`. */
  ColumnsMode?: 'partial' | 'exhaustive';
}

export interface IDiscriminationMap {
  /**
   * DB field that holds inheritance value
   */
  Field: string;

  /**
   * Field values mapped for proper models
   */
  Models: Map<string, Constructor<ModelBase>> | null;
}

export interface IDiscriminationEntry {
  Key: string;
  Value: Constructor<ModelBase>;
}

export enum RelationType {
  One,
  Many,
  ManyToMany,
  Query,
  Virtual
}

/**
 * What `save()` does with a row that was removed from a relation.
 *
 * - `nullify` — clear the child's foreign key, leaving the row. The default.
 * - `delete` — delete the child row.
 * - `soft-delete` — stamp the child's `@SoftDelete` column. Requires the target to carry one.
 * - `disable` — do nothing; the caller manages orphans by hand.
 */
export enum OrphanPolicy {
  Nullify = 'nullify',
  Delete = 'delete',
  SoftDelete = 'soft-delete',
  Disable = 'disable',
}

export type ForwardRefFunction = () => Constructor<ModelBase>;

/**
 * Returns result of last insert or affected rows ( eg. rows affected would be 0 if insert is ignored )
 */
export interface IUpdateResult {
  RowsAffected: number;
  LastInsertId: number;
}

/**
 * Result of an INSERT. Extends IUpdateResult so existing RowsAffected / LastInsertId readers
 * keep working. `LastInsertId` is 0 when the dialect reports no identity value ( uuid and
 * assigned keys ); `Returning` holds the rows the dialect echoed back, empty when unsupported.
 */
export interface IInsertResult extends IUpdateResult {
  Returning: any[];
}

/**
 * Options for `ModelBase.save()`.
 */
export interface ISaveOptions {
  /**
   * Re-read the current database state of every already-persisted model in the graph inside
   * the transaction and diff against that, instead of against the snapshot taken at
   * hydration. Costs one SELECT per involved table; use it when another process may have
   * changed the same rows since they were loaded.
   */
  reload?: boolean;

  /**
   * Maximum number of rows per batched statement — junction inserts and the key lists of
   * orphan statements. Defaults to 100. Rows whose primary key the database generates are
   * always inserted one statement at a time so the generated key can be read back exactly.
   */
  chunk?: number;
}

/**
 * What one `save()` actually did.
 */
export interface ISaveResult {
  Inserted: number;
  Updated: number;
  Deleted: number;
  SoftDeleted: number;
  JunctionInserted: number;
  JunctionUpdated: number;
  JunctionDeleted: number;
}

export interface IRelationDescriptor {
  /**
   * Name of relations, defaults for property name in model that owns relation
   */
  Name: string;

  /**
   * Is it one-to-one, one-to-many or many-to-many
   */
  Type: RelationType;

  TargetModelType: Constructor<ModelBase> | ForwardRefFunction | string;

  /**
   * Relation model (  foreign )
   */
  TargetModel: Constructor<ModelBase> & IModelStatic;

  /**
   * Relation owner
   */
  SourceModel: (Constructor<ModelBase> & IModelStatic) | null;

  /**
   * Relation foreign key (one to one, one to many)
   */
  ForeignKey: string;

  /**
   * Relation primary key (one to one, one to many)
   */
  PrimaryKey: string;

  /**
   * Used in many to many relations, model for join table
   */
  JunctionModel?: Constructor<ModelBase>

  /**
   * Join table foreign keys, defaults to auto generated field names. Can be override.
   */
  JunctionModelTargetModelFKey_Name?: string;
  JunctionModelSourceModelFKey_Name?: string;

  /**
   * Callback for returning query for relations. For use as custom relation queries
   * 
   * @param data fetched data to prepare relation eg. parent model to extract primary key
   * @returns 
   */
  Callback?: (data: ModelBase[]) => ISelectQueryBuilder

  /**
   * When using custom @Quuery relation, this function is used to map retrieved data to model
   * @param data 
   * @returns 
   */
  Mapper?: (owner: ModelBase, data: ModelBase[]) => ModelBase | ModelBase[];

  JoinMode?: 'LeftJoin' | 'RightJoin';

  /**
   * Is this relation recursive ? Used for hierarchical / paren one-to-one relations
   */
  Recursive: boolean;

  /**
   * What happens to a member removed from this relation during `save()`.
   * Unset means "decide from the foreign key's nullability" — see `resolveOrphanPolicy`.
   */
  Orphan?: OrphanPolicy;

  /**
   * Relation factory, sometimes we dont want to create standard relation object
   */
  Factory?: (model: ModelBase<unknown>, relation: IRelationDescriptor, container: IContainer, data: any[]) => Relation<ModelBase<unknown>, ModelBase<unknown>, typeof ModelBase<ModelBase<unknown>>>;

  /**
   *  sometimes we dont want to create standard relation object, so we create type
   *  that is passed in this property
   */
  RelationClass?: Constructor<Relation<ModelBase<unknown>, ModelBase<unknown>, typeof ModelBase<ModelBase<unknown>>>> | (() => Constructor<Relation<ModelBase<unknown>, ModelBase<unknown>, typeof ModelBase<ModelBase<unknown>>>>);
}

export interface IModelStatic extends Constructor<ModelBase<unknown>> {
  where<T extends typeof ModelBase>(val: boolean): ISelectQueryBuilder<Array<InstanceType<T>>>;
  where<T extends typeof ModelBase>(func: WhereFunction<InstanceType<T>>): ISelectQueryBuilder<Array<InstanceType<T>>>;
  where<T extends typeof ModelBase>(val: PartialArray<InstanceType<T>> | PickRelations<T>): ISelectQueryBuilder<Array<InstanceType<T>>>;
  where<T extends typeof ModelBase>(column: string, operator: Op, value: any): ISelectQueryBuilder<Array<InstanceType<T>>>;
  where<T extends typeof ModelBase>(column: string, value: any): ISelectQueryBuilder<Array<InstanceType<T>>>;
  where<T extends typeof ModelBase>(statement: Wrap): ISelectQueryBuilder<Array<InstanceType<T>>>;
  where<T extends typeof ModelBase>(column: string | boolean | WhereFunction<InstanceType<T>> | RawQuery | PartialArray<InstanceType<T>> | Wrap | PickRelations<T>, operator?: Op | any, value?: any): ISelectQueryBuilder<Array<InstanceType<T>>>;
  where<T extends typeof ModelBase>(column: string | boolean | WhereFunction<InstanceType<T>> | RawQuery | PartialArray<InstanceType<T>> | Wrap | PickRelations<T>, _operator?: Op | any, _value?: any): ISelectQueryBuilder<Array<InstanceType<T>>>;
  destroy<T extends typeof ModelBase>(pk?: any | any[]): IDeleteQueryBuilder<InstanceType<T>> & Promise<IUpdateResult>;
  create<T extends typeof ModelBase>(data: Partial<InstanceType<T>>): Promise<InstanceType<T>>;
  query<T extends typeof ModelBase>(): ISelectQueryBuilder<Array<InstanceType<T>>>;
  count<T extends typeof ModelBase>(callback?: (builder: IWhereBuilder<T>) => void): Promise<number>;
  count(): Promise<number>;
  update<T extends typeof ModelBase>(data: Partial<InstanceType<T>>): IUpdateQueryBuilder<InstanceType<T>>;
  exists(pk: any): Promise<boolean>;
  get<T extends typeof ModelBase>(pk: any): Promise<InstanceType<T>>;
  insert<T extends typeof ModelBase>(data: InstanceType<T> | Partial<InstanceType<T>> | Array<InstanceType<T>> | Array<Partial<InstanceType<T>>>, insertBehaviour?: InsertBehaviour): Promise<IUpdateResult>;

  getModelDescriptor(): IModelDescriptor;
  getRelationDescriptor(relation: string): IRelationDescriptor;

  whereExists<R extends typeof ModelBase, T extends typeof ModelBase>(relation: string, func: WhereFunction<InstanceType<R>>): ISelectQueryBuilder<Array<InstanceType<T>>>;
  whereExists<T extends typeof ModelBase>(query: ISelectQueryBuilder<T>): ISelectQueryBuilder<Array<InstanceType<T>>>;
  whereNotExists<R extends typeof ModelBase, T extends typeof ModelBase>(relation: string, func: WhereFunction<InstanceType<R>>): ISelectQueryBuilder<Array<InstanceType<T>>>;
  whereNotExists<T extends typeof ModelBase>(query: ISelectQueryBuilder<T>): ISelectQueryBuilder<Array<InstanceType<T>>>;

  /**
   * Gets schema for filter columns of this model
   */
  filterSchema(): object;

  /**
   * Get list of filterable columns
   */
  filterColumns(): {
    column: string;
    operators: string[];
  };
}

export interface IModelBase {
  ModelDescriptor: IModelDescriptor | null;
  Container: IContainer;
  PrimaryKeyName: string[];
  PrimaryKeyValue: any;

  /** Whether save() would write anything. Derived from the snapshot; no setter. */
  readonly IsDirty: boolean;

  /**
   * Diff baseline captured at hydration, or null for a model that has never been in the database.
   */
  Snapshot: IModelSnapshot | null;

  /** `true` until the row has been in the database - there is no diff baseline. */
  readonly IsNew: boolean;

  /** Captures the current column values as the diff baseline. */
  takeSnapshot(): void;

  /** Captures relation `name`'s current member primary keys into the baseline. */
  snapshotRelation(name: string): void;

  /** Discards the diff baseline. */
  clearSnapshot(): void;

  /** Column-level differences between the baseline and the current values, old and new. */
  changeSet(): IModelChange[];

  /**
   * Persists this model and everything reachable from it in one transaction.
   */
  save(options?: ISaveOptions): Promise<ISaveResult>;

  getFlattenRelationModels(): IModelBase[];

  /**
   * Fills the model from a database row, every key of it.
   *
   * @param data - a row
   */
  hydrate(data: Partial<this>): void;

  /**
   * Fills the model from application or request data: only its columns and relations, and not its `@Guarded()`
   * ones unless `options.withGuarded` is set.
   *
   * @param data - values by column or relation name
   * @param options - fill options
   */
  fill(data: Partial<this>, options?: IFillOptions): void;

  /**
   *
   * Attachess model to proper relation an sets foreign key
   *
   * @param data - model to attach
   */
  attach(data: ModelBase): void;

  /**
   * Extracts all data from model. It takes only properties that exists in DB. Does not dehydrate related data.
   *
   * @param omit - fields to omit
   */
  dehydrate(options?: IDehydrateOptions): ModelData<this>;

  /**
   *
   * Extracts all data from model with relation data. Relation data are dehydrated recursively.
   *
   * @param omit - fields to omit
   */
  dehydrateWithRelations(options?: IDehydrateOptions): ModelDataWithRelationData<this>;

  /**
   * deletes enitt from db. If model have SoftDelete decorator, model is marked as deleted
   */
  destroy(): Promise<IUpdateResult>;
  /**
   * If model can be in achived state - sets archived at date and saves it to db
   */
  archive(): Promise<IUpdateResult>;

  /**
   * Updates model to db
   */
  update(): Promise<IUpdateResult>;

  /**
   * Save all changes to db. It creates new entry id db or updates existing one if
   * primary key exists
   */
  insert(insertBehaviour: InsertBehaviour): Promise<IUpdateResult>;

  /**
   *
   * Shorthand for inserting model when no primary key exists, or update
   * its value in db if primary key is set
   */
  insertOrUpdate(): Promise<IUpdateResult>;

  /**
   * Gets model data from database and returns as fresh instance.
   *
   * If primary key is not fetched, tries to load by columns with unique constraint.
   * If there is no unique columns or primary key, throws error
   */
  fresh(): Promise<this>;

  /**
   * Refresh model from database.
   *
   * If no primary key is set, tries to fetch data base on columns
   * with unique constraints. If none exists, throws exception
   */
  refresh(): Promise<void>;

  /**
   * Used for JSON serialization
   */
  toJSON(): any;

  driver(): OrmDriver;
}

export interface IJunctionProperty {
  Name: string;

  Model: Constructor<ModelBase>;
}

/**
 * Table column description, used in models to build schema, validate & other stuff
 */
export interface IColumnDescriptor {
  /**
   * Columnt  type eg int, varchar, text
   */
  Type: string;

  /**
   * Max character lenght handled in column
   */
  MaxLength: number;

  /**
   * Column comment, use it for documentation purposes.
   */
  Comment: string;

  /**
   * Default column value
   */
  DefaultValue: any;

  /**
   * Full database type with size/length info & sign eg. int(10) unsigned if avaible
   */
  NativeType: string;

  /**
   * Numeric types sign
   */
  Unsigned: boolean;

  /**
   * Is column nullable (can be null)
   */
  Nullable: boolean;

  /**
   * Is column primary key
   */
  PrimaryKey: boolean;

  /**
   * Is column auto increment
   */
  AutoIncrement: boolean;

  /**
   * Column name
   */
  Name: string;

  /**
   * Value converter between database & model
   */
  Converter: IValueConverter | null | undefined;

  /**
   * JSON schema definition build for this column. Used to automate data validation
   */
  Schema: any;

  /**
   * Does have unique constraint
   */
  Unique: boolean;

  /**
   * The names of the unique indexes (a UNIQUE constraint's included) that hold the column and that an upsert can
   * target, each as a whole: set, even empty, by a driver that reads them (PostgreSQL, SQL Server), and then it alone
   * decides the column's conflict targets. Unset: a `Unique` column is a target of its own.
   */
  UniqueConstraints?: string[];

  /**
   * The names among `UniqueConstraints` of the indexes that treat NULLs as equal (PostgreSQL 15+
   * `UNIQUE NULLS NOT DISTINCT`): a row holding NULL in the column still conflicts there.
   */
  NullsNotDistinct?: string[];

  /**
   * Is uuid generated column
   */
  Uuid: boolean | undefined;

  /** Set by `@Ignore()`: the property is never written, and relation queries do not select it. */
  Ignore: boolean;

  /**
   * Is column generated eg. sum,min,max & group by
   */
  Aggregate: boolean;

  /**
   * Is column virtual ( not exists in DB )
   */
  Virtual: boolean;

  // is this column a foreign key
  IsForeignKey: boolean;

  ForeignKeyDescription: {
    From: string;
    To: string;
    Table: string;
  } | null | undefined;
}

/**
 * Value converter between model & database data types
 */
export interface IValueConverter {
  /**
   * Converts value to database type
   *
   * @param value - value to convert
   */
  toDB(value: any, model: ModelBase, column: IColumnDescriptor, options: any, dehydrateOptions?: IDehydrateOptions): any;

  /**
   * Converts value from database type eg. mysql timestamp to DateTime
   *
   * @param value - value to convert
   */
  fromDB(value: any, rawData: any, options: any): any;

  /**
   * Value copy of `value` to hold as the `save()` diff baseline, for a converter whose
   * runtime type the ORM cannot copy on its own.
   *
   * Implement this together with {@link snapshotEquals} whenever `fromDB` returns a MUTABLE
   * instance of a class the ORM does not own. Without it the baseline can only either alias
   * the live object — making the diff permanently empty, so edits to the column are silently
   * never written — or treat the column as always-changed. The ORM takes the second, loud
   * option; this hook is how a converter opts into a precise diff instead.
   *
   * Immutable value types (the column always gets a fresh instance on assignment) need
   * neither hook: reference equality already answers the question.
   *
   * @param value - the converted, in-memory column value
   */
  snapshotValue?(value: any): any;

  /**
   * Diff equality for two values produced by this converter — the baseline from
   * {@link snapshotValue} and the model's current value.
   *
   * @param a - baseline value
   * @param b - current value
   */
  snapshotEquals?(a: any, b: any): boolean;
}

/**
 * Model timestamps description
 */
export interface IModelTimestampDescriptor {
  /**
   * Created at column name
   */
  CreatedAt: string;

  /**
   * Updated at column name
   */
  UpdatedAt: string;
}

/**
 * Model soft delete description
 */
export interface IModelSoftDeleteDescriptor {
  /**
   * Deleted at column name
   */
  DeletedAt: string;
}

@NewInstance()
export abstract class OrmMigration {
  /**
   *
   * Migrate up - create tables, indices etc.
   * Be aware that model function are not avaible yet. To fill tables with
   * data use fill function
   */
  public abstract up(connection: OrmDriver): Promise<void>;

  /**
   * Migrate down - undo changes made in up
   */
  public abstract down(connection: OrmDriver): Promise<void>;

  /**
   * Migrate data - execute AFTER orm module has been initialized
   *
   * It means that all model & relations are avaible
   */
  public async data(): Promise<void> { }
}

/**
 * Model archived description
 */
export interface IModelArchivedDescriptor {
  /**
   * Archived at column name
   */
  ArchivedAt: string;
}

export interface IQueryLimit {
  limit?: number;
  offset?: number;
}

export interface ISort {
  column: string;
  order: SortOrder;

  /**
   * Alias of the table the column belongs to, set when the sort was merged in from a joined relation
   */
  tableAlias?: string;
}

/** `ISort` whose column the strict typing checks against the model. */
export type ColumnSort<M> = Omit<ISort, 'column'> & { column: ColumnRef<M> };
type SortInput<M, C> = Partial<Omit<ISort, 'column'>> & { column?: LiteralColumn<M, C> };

export interface IQueryBuilder {
  Table: string;
  TableAlias: string;
  Database: string;
  database(database: string): IQueryBuilder;
  from(table: string, alias?: string): this;
  setAlias(alias: string): this;

  Driver: OrmDriver;
  Container: IContainer;
}

export interface ILimitBuilder<T> {
  take(count: number): this;
  skip(count: number): this;
  first(): Promise<Unbox<T>>;
  takeFirst(): this;
  firstOrFail(): Promise<Unbox<T>>;
  firstOrThrow(error: Error | ((output: ICompilerOutput) => Error)): Promise<Unbox<T>>;
  orThrow(error: Error | ((output: ICompilerOutput) => Error)): Promise<Unbox<T>>;
  getLimits(): IQueryLimit;
}

export interface IOrderByBuilder {
  orderBy(column: string): this;
  orderByDescending(column: string): this;
  order(column: string, direction?: SortOrder): this;
  order(sort: Partial<ISort> | Array<Partial<ISort> | null | undefined> | null | undefined): this;
  orderable(...columns: string[]): this;
  getOrderable(): string[];
  getSort(): ISort | null;
  getSorts(): ISort[];
}

export interface IColumnsBuilder {
  /**
   * clears selected columns
   */
  clearColumns(): this;

  /**
   *
   * Select columns from db result ( multiple at once )
   *
   * @param names - column names to select
   */
  columns(names: string[]): this;

  /**
   * Return selected columns in this query
   */
  getColumns(): IQueryStatement[];

  /**
   * Selects single column from DB result with optional alias
   * Can be used multiple times
   *
   * @param column - column to select
   * @param alias - column alias ( optional )
   */
  select(column: string, alias?: string): this;

  /**
   * Selects custom values from DB. eg. Count(*)
   *
   * @param rawQuery - raw query to be executed
   */
  select(rawQuery: RawQuery): this;

  /**
   * Selects multiple columns at once with aliases. Map key property is column name, value is its alias
   *
   * @param columns - column list with aliases
   */
  // tslint:disable-next-line: unified-signatures
  select(columns: Map<string, string>): this;
}

/**
 * One branch of `whereAny()` / `whereAll()` / `whereNone()`: what `where()` takes as its only argument, except a `Lazy`,
 * which cannot be compiled inside a group yet.
 */
export type WhereBranch<T> = boolean | WhereFunction<T> | RawQuery | Partial<ModelDataWithRelationDataSearchable<SourceRow<Unbox<T>>>>;

export interface IWhereBuilder<T> {
  Statements: IQueryStatement[];

  /** False when every statement is a group with no condition inside, so the builder compiles to nothing. */
  hasCondition(): boolean;

  when(condition: boolean, callback?: WhereFunction<T>, callbackElse?: WhereFunction<T>): this;

  where(val: boolean): this;
  where(func: WhereFunction<T>): this;
  where(val: Partial<ModelDataWithRelationDataSearchable<SourceRow<Unbox<T>>>>): this;
  where(func: Lazy<void>): this;
  where<C extends WhereColumn<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, operator: Op | SqlOperator, value: WhereValue<Unbox<T>, C>): this;
  where<C extends WhereColumn<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, value: WhereValue<Unbox<T>, C>): this;
  where(statement: Wrap): this;
  where(column: WhereCatchAllColumn<Unbox<T>> | boolean | WhereFunction<T> | Lazy<void> | RawQuery | Partial<ModelDataWithRelationDataSearchable<SourceRow<Unbox<T>>>> | Wrap | null | undefined, operator?: WhereOperator<Op | SqlOperator>, value?: any): this;

  orWhere(val: boolean): this;
  orWhere(func: WhereFunction<T>): this;
  orWhere(val: Partial<ModelDataWithRelationDataSearchable<SourceRow<Unbox<T>>>>): this;
  orWhere(func: Lazy<void>): this;
  orWhere<C extends WhereColumn<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, operator: Op | SqlOperator, value: WhereValue<Unbox<T>, C>): this;
  orWhere<C extends WhereColumn<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, value: WhereValue<Unbox<T>, C>): this;
  orWhere(statement: Wrap): this;
  orWhere(column: WhereCatchAllColumn<Unbox<T>> | boolean | WhereFunction<T> | RawQuery | Wrap | Partial<ModelDataWithRelationDataSearchable<SourceRow<Unbox<T>>>> | null | undefined, operator?: WhereOperator<Op | SqlOperator>, value?: any): this;

  andWhere(val: boolean): this;
  andWhere(func: WhereFunction<T>): this;
  andWhere(val: Partial<ModelDataWithRelationDataSearchable<SourceRow<Unbox<T>>>>): this;
  andWhere(func: Lazy<void>): this;
  andWhere<C extends WhereColumn<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, operator: Op | SqlOperator, value: WhereValue<Unbox<T>, C>): this;
  andWhere<C extends WhereColumn<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, value: WhereValue<Unbox<T>, C>): this;
  andWhere(statement: Wrap): this;
  andWhere(column: WhereCatchAllColumn<Unbox<T>> | boolean | Lazy<void> | WhereFunction<T> | RawQuery | Wrap | Partial<ModelData<SourceRow<Unbox<T>>>> | null | undefined, operator?: WhereOperator<Op | SqlOperator>, value?: any): this;

  whereObject(obj: Partial<ModelData<SourceRow<Unbox<T>>>>): this;
  whereNotNull(column: DeclaredColumn<Unbox<T>> | Wrap): this;
  whereNotNull<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C> | Wrap): this;
  whereNull(column: DeclaredColumn<Unbox<T>> | Wrap): this;
  whereNull<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C> | Wrap): this;
  whereNot(column: DeclaredColumn<Unbox<T>>, val: unknown): this;
  whereNot<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, val: unknown): this;
  /** `NOT ( ... )` over the group the callback builds; an empty group negates to no row. */
  whereNot(condition: WhereFunction<T>): this;
  /** `column != value`, or `NOT ( ... )` over the group the callback builds, ORed with what precedes. */
  orWhereNot(column: DeclaredColumn<Unbox<T>>, val: unknown): this;
  orWhereNot<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, val: unknown): this;
  orWhereNot(condition: WhereFunction<T>): this;
  /** `( b1 OR b2 ... )`; with no branch it matches no row, and a branch without a condition makes it hold for every row. */
  whereAny(...branches: WhereBranch<T>[]): this;
  orWhereAny(...branches: WhereBranch<T>[]): this;
  /** `( b1 AND b2 ... )`; with no branch it adds no condition. */
  whereAll(...branches: WhereBranch<T>[]): this;
  orWhereAll(...branches: WhereBranch<T>[]): this;
  /** `NOT ( b1 OR b2 ... )`, no branch holds; with no branch it adds no condition. */
  whereNone(...branches: WhereBranch<T>[]): this;
  orWhereNone(...branches: WhereBranch<T>[]): this;
  whereIn(column: DeclaredColumn<Unbox<T>> | Wrap, val: unknown[] | ISelectQueryBuilder): this;
  whereIn<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C> | Wrap, val: unknown[] | ISelectQueryBuilder): this;
  whereNotIn(column: DeclaredColumn<Unbox<T>> | Wrap, val: unknown[] | ISelectQueryBuilder): this;
  whereNotIn<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C> | Wrap, val: unknown[] | ISelectQueryBuilder): this;
  whereExist<R>(query: ISelectQueryBuilder | string, callback?: WhereFunction<R>): this;
  whereNotExists<R>(query: ISelectQueryBuilder | string, callback?: WhereFunction<R>): this;
  whereBetween(column: DeclaredColumn<Unbox<T>>, val: unknown[]): this;
  whereBetween<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, val: unknown[]): this;
  whereNotBetween(column: DeclaredColumn<Unbox<T>>, val: unknown[]): this;
  whereNotBetween<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, val: unknown[]): this;
  whereInSet(column: DeclaredColumn<Unbox<T>>, val: unknown[]): this;
  whereInSet<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, val: unknown[]): this;
  whereNotInSet(column: DeclaredColumn<Unbox<T>>, val: unknown[]): this;
  whereNotInSet<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, val: unknown[]): this;
  /** `column` equals, as text, one element of the JSON array of strings in the transaction-local session setting `setting`; wrap a non-text column with `Wrapper.Text()`. */
  whereInSessionList(column: DeclaredColumn<Unbox<T>> | Wrap, setting: string): this;
  whereInSessionList<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, setting: string): this;
  /** The columns equal, as text, the fields of one object of the JSON array in `setting`; `where` names field values that object must have. */
  whereInSessionRecords(fields: Readonly<Record<string, DeclaredColumn<Unbox<T>> | Wrap>>, setting: string, where?: Readonly<Record<string, string>>): this;
  whereInSessionRecords<const F extends Readonly<Record<string, ColumnRef<Unbox<T>> | Wrap>>>(fields: F & NoInfer<{ readonly [K in keyof F]: F[K] extends Wrap ? F[K] : LiteralColumn<Unbox<T>, F[K]> }>, setting: string, where?: Readonly<Record<string, string>>): this;
  /** The text of the transaction-local session setting `setting` is `value`. */
  whereSessionSetting(setting: string, value: string): this;
  /** `column` equals the text of the transaction-local session setting `setting`; an unset or empty setting matches no row. */
  whereColumnIsSessionSetting(column: DeclaredColumn<Unbox<T>> | Wrap, setting: string): this;
  whereColumnIsSessionSetting<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, setting: string): this;
  /** The database user running the statement is a member of `role`, directly or through other roles. */
  whereMemberOfRole(role: string): this;
  /** `table` has a row level security policy that `filter` keeps; `whereNot()` around it asks for none. */
  wherePolicyExists(table: string, filter?: PolicyFilter): this;
  /** `left <op> right` over two columns; `right` may be `outer(column)`, a column of an enclosing query, or `concat(...)` of values and columns. */
  whereColumn(left: DeclaredColumn<Unbox<T>> | Wrap, operator: Op, right: DeclaredColumn<Unbox<T>> | Wrap | OuterColumn | ConcatExpression): this;
  whereColumn<C extends ColumnRef<Unbox<T>>, R extends ColumnRef<Unbox<T>>>(left: LiteralColumn<Unbox<T>, C> | Wrap, operator: Op, right: LiteralColumn<Unbox<T>, R> | Wrap | OuterColumn | ConcatExpression): this;
  whereStartsWith(column: DeclaredColumn<Unbox<T>>, prefix: string): this;
  whereStartsWith<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, prefix: string): this;
  /** `column = value` byte for byte on every dialect, trailing spaces included; an index on `column` is still sought. */
  whereExactly(column: DeclaredColumn<Unbox<T>>, value: string): this;
  whereExactly<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, value: string): this;
  /**
   * `column` holds a datetime the driver reads back as a valid date: not NULL, and not a value the database keeps but the
   * converter cannot read (an infinity, a zero day, malformed text). `whereNot()` of it finds the NULL and the unreadable values.
   */
  whereReadableDatetime(column: DeclaredColumn<Unbox<T>>): this;
  whereReadableDatetime<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>): this;

  // join-scoped conditions - land in relation JOIN ON clause instead of parent WHERE
  whereOnJoin(callback: WhereFunction<T>): this;

  clearWhere(): this;
}

export interface IWithRecursiveBuilder {
  CteRecursive: IQueryStatement | undefined;

  withRecursive(recKeyName: string, pkKeyName: string): this;

  /**
   * Drops the recursive CTE, so this builder compiles as a plain SELECT. Used on the clones
   * that make up the CTE's own anchor and recursive members, which must not be recursive
   * themselves.
   */
  clearRecursive(): this;
}

export interface IGroupByBuilder {
  GroupStatements: IQueryStatement[];

  clearGroupBy(): this;
  groupBy(expression: RawQuery | string): this;
}

/**
 * Column methods of a select over its row type. `IColumnsBuilder`, `IOrderByBuilder` and `IGroupByBuilder`
 * carry no row type, so they are re-declared here. Method parameter bivariance keeps a select builder
 * assignable to the untyped interfaces.
 */
export interface ITypedColumnsBuilder<T> extends IColumnsBuilder, IOrderByBuilder, IGroupByBuilder {
  columns<C extends ColumnName<Unbox<T>>>(names: C[]): StrictNarrowed<this, T, Reproject<Unbox<T>, PickColumns<Unbox<T>, C>>>;
  columns<C extends ColumnRef<Unbox<T>>>(names: LiteralColumn<Unbox<T>, C>[]): this;

  select(column: '*'): this;
  select<C extends ColumnName<Unbox<T>>>(column: C): StrictNarrowed<this, T, Project<Unbox<T>, PickColumns<Unbox<T>, C>>>;
  select<C extends ColumnName<Unbox<T>>, A extends string>(column: C, alias: A): StrictAliasNarrowed<this, T, A, Project<Unbox<T>, Record<A, ColumnTypeOf<Unbox<T>, C>>>>;
  select<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, alias?: string): this;
  select(rawQuery: RawQuery): this;
  select(columns: Map<string, string>): this;

  orderBy(column: DeclaredColumn<Unbox<T>>): this;
  orderBy<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>): this;
  orderByDescending(column: DeclaredColumn<Unbox<T>>): this;
  orderByDescending<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>): this;
  order(column: DeclaredColumn<Unbox<T>>, direction?: SortOrder): this;
  order<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, direction?: SortOrder): this;
  order<C extends ColumnRef<Unbox<T>>>(sort: SortInput<Unbox<T>, C> | Array<SortInput<Unbox<T>, C> | null | undefined> | null | undefined): this;

  groupBy(expression: RawQuery | DeclaredColumn<Unbox<T>>): this;
  groupBy<C extends ColumnRef<Unbox<T>>>(expression: RawQuery | LiteralColumn<Unbox<T>, C>): this;
}

/**
 * Dummy abstract class for allowing to add extensions for builder via declaration merging & mixins
 */
//@ts-ignore
export interface ISelectBuilderExtensions<T> { }

export interface IJoinBuilder {
  JoinStatements: IQueryStatement[];

  /** The ON conditions the query middlewares require of a table this builder joins. A select builder has it. */
  joinConditions?(join: IJoinDescription, lists?: JoinMiddlewareLists): IQueryStatement[];

  clearJoins(): this;

  innerJoin(query: RawQuery): this;
  innerJoin<R = ModelBase>(relation: string, callback?: (this: IWhereBuilder<R>) => void, queryCallback?: (this: ISelectQueryBuilder<R>) => void): this;
  innerJoin<R = ModelBase>(model: Constructor<ModelBase>, callback?: (this: IWhereBuilder<R>, queryCallback?: (this: ISelectQueryBuilder<R>) => void) => void): this;
  innerJoin<R = ModelBase>(options: IJoinStatementOptions<R>): this;

  leftJoin(expression: RawQuery): this;
  leftJoin<R = ModelBase>(options: IJoinStatementOptions<R>): this;
  leftJoin<R = ModelBase>(relation: string, callback?: (this: IWhereBuilder<R>) => void, queryCallback?: (this: ISelectQueryBuilder<R>) => void): this;
  leftJoin<R = ModelBase>(model: Constructor<ModelBase>, callback?: (this: IWhereBuilder<R>) => void, queryCallback?: (this: ISelectQueryBuilder<R>) => void): this;

  leftOuterJoin(query: RawQuery): this;
  leftOuterJoin<R = ModelBase>(options: IJoinStatementOptions<R>): this;
  leftOuterJoin<R = ModelBase>(relation: string, callback?: (this: IWhereBuilder<R>) => void, queryCallback?: (this: ISelectQueryBuilder<R>) => void): this;
  leftOuterJoin<R = ModelBase>(model: Constructor<ModelBase>, callback?: (this: IWhereBuilder<R>) => void, queryCallback?: (this: ISelectQueryBuilder<R>) => void): this;

  rightJoin(expression: RawQuery): this;
  rightJoin<R = ModelBase>(options: IJoinStatementOptions<R>): this;
  rightJoin<R = ModelBase>(relation: string, callback?: (this: IWhereBuilder<R>) => void, queryCallback?: (this: ISelectQueryBuilder<R>) => void): this;
  rightJoin<R = ModelBase>(model: Constructor<ModelBase>, callback?: (this: IWhereBuilder<R>) => void, queryCallback?: (this: ISelectQueryBuilder<R>) => void): this;


  rightOuterJoin(expression: RawQuery): this;
  rightOuterJoin<R = ModelBase>(options: IJoinStatementOptions<R>): this;
  rightOuterJoin<R = ModelBase>(relation: string, callback?: (this: IWhereBuilder<R>) => void, queryCallback?: (this: ISelectQueryBuilder<R>) => void): this;
  rightOuterJoin<R = ModelBase>(model: Constructor<ModelBase>, callback?: (this: IWhereBuilder<R>) => void, queryCallback?: (this: ISelectQueryBuilder<R>) => void): this;

  fullOuterJoin(expression: RawQuery): this;
  fullOuterJoin<R = ModelBase>(options: IJoinStatementOptions<R>): this;
  fullOuterJoin<R = ModelBase>(relation: string, callback?: (this: IWhereBuilder<R>) => void, queryCallback?: (this: ISelectQueryBuilder<R>) => void): this;
  fullOuterJoin<R = ModelBase>(model: Constructor<ModelBase>, callback?: (this: IWhereBuilder<R>) => void, queryCallback?: (this: ISelectQueryBuilder<R>) => void): this;

  crossJoin(expression: RawQuery): this;
  crossJoin<R = ModelBase>(options: IJoinStatementOptions<R>): this;
  crossJoin<R = ModelBase>(relation: string, callback?: (this: IWhereBuilder<R>) => void, queryCallback?: (this: ISelectQueryBuilder<R>) => void): this;
  crossJoin<R = ModelBase>(model: Constructor<ModelBase>, callback?: (this: IWhereBuilder<R>, queryCallback?: (this: ISelectQueryBuilder<R>) => void) => void): this;

  join<_R = ModelBase>(method: JoinMethod, expression: RawQuery): this;
  join<R = ModelBase>(method: JoinMethod, relation: string, callback?: (this: IWhereBuilder<R>, queryCallback?: (this: ISelectQueryBuilder<R>) => void) => void): this;
  join<R = ModelBase>(method: JoinMethod, model: Constructor<ModelBase>, callback?: (this: IWhereBuilder<R>, queryCallback?: (this: ISelectQueryBuilder<R>) => void) => void): this;
  join<R = ModelBase>(method: JoinMethod, options: IJoinStatementOptions<R>): this;
}

export interface IBuilder<T> extends PromiseLike<T> {
  /** @deprecated since 4.0: use `attachMiddleware()`. */
  middleware(middleware: IQueryMiddleware<T>): this;
  /** @deprecated since 4.0: use `attachMiddleware()`. */
  middleware(middleware: IQueryMiddleware): this;

  /** The middlewares attached to this builder, in attach order. */
  readonly Middlewares: readonly IQueryMiddleware[];

  /** What packages keep on this builder; see `Builder.Context`. */
  Context: BuilderContext;

  /** Adds a query middleware to this builder only; see `Builder.attachMiddleware()`. */
  attachMiddleware(middleware: IQueryMiddleware<T>): this;
  attachMiddleware(middleware: IQueryMiddleware): this;

  /** Takes an attached query middleware off this builder; see `Builder.removeMiddleware()`. */
  removeMiddleware(middleware: IQueryMiddleware | Class<IQueryMiddleware>): this;

  /** Whether this builder's list holds the middleware, registered or attached. */
  checkMiddleware(middleware: IQueryMiddleware | Class<IQueryMiddleware>): boolean;

  /** The query middlewares of this builder, in `order`. */
  readonly QueryMiddlewares: readonly IQueryMiddleware[];

  /** The model, table and query method this builder builds: its registered query middlewares are those registered for it. */
  readonly QueryTarget: IQueryTarget;

  toDB(): ICompilerOutput | ICompilerOutput[];

  /**
   * Executes the query and resolves with its result.
   *
   * The single execution entry point — `then()` delegates to it. Execution is memoized:
   * a builder runs at most once, and awaiting it again resolves with the same result.
   * Use `clone()` when a second round-trip is intended.
   */
  execute(): Promise<T>;
}

/** @spinajs query update */
export interface IUpdateQueryBuilder<T> extends IColumnsBuilder, IWhereBuilder<T> {
  /** Adds `column = column + by` to the SET list; calls on one column add up. */
  increment(column: DeclaredColumn<Unbox<T>>, by?: number): this;
  increment<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, by?: number): this;
}

/** @spinajs query delete */
export interface IDeleteQueryBuilder<T> extends IWhereBuilder<T>, ILimitBuilder<T> { }

/** The statement a relation list's `sync()` hands to its callback: its orphan delete or soft-delete stamp. Packages add methods to it by declaration merging, as they do for the update and delete builders. */
export interface IRelationSyncStatement extends IWhereBuilder<unknown> {
  /** The statement's context; `Context.relationSync` names the relation list that built it. */
  readonly Context: BuilderContext;

  // Keeps the interface non-empty (no-empty-object-type); never set.
  readonly __relationSyncStatement?: never;
}

/** @spinajs query select */
export interface ISelectQueryBuilder<T = unknown> extends ITypedColumnsBuilder<T>, ILimitBuilder<T>, IWhereBuilder<T>, IJoinBuilder, IWithRecursiveBuilder, IQueryBuilder, IBuilder<T> {
  get Relations(): IOrmRelation[];

  min<C extends ColumnName<Unbox<T>>, A extends string>(column: C, as: A): StrictAliasNarrowed<this, T, A, Project<Unbox<T>, Record<A, MinMaxValue<Unbox<T>, C> | null>>>;
  min(column: DeclaredColumn<Unbox<T>>, as?: string): this;
  min<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, as?: string): this;
  max<C extends ColumnName<Unbox<T>>, A extends string>(column: C, as: A): StrictAliasNarrowed<this, T, A, Project<Unbox<T>, Record<A, MinMaxValue<Unbox<T>, C> | null>>>;
  max(column: DeclaredColumn<Unbox<T>>, as?: string): this;
  max<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, as?: string): this;
  // The column stays optional: `count(maybe)` with `maybe: string | undefined` compiled before typed columns.
  count<A extends string = 'count', C extends ColumnRef<Unbox<T>> = ColumnName<Unbox<T>>>(column?: LiteralColumn<Unbox<T>, C>, as?: A): StrictAliasNarrowed<this, T, A, Reproject<Unbox<T>, Record<A, AggregateValue>>>;
  selectCount(column?: DeclaredColumn<Unbox<T>>, as?: string): Promise<number>;
  selectCount<C extends ColumnRef<Unbox<T>>>(column?: LiteralColumn<Unbox<T>, C>, as?: string): Promise<number>;
  sum<A extends string, C extends ColumnRef<Unbox<T>> = ColumnName<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, as: A): StrictAliasNarrowed<this, T, A, Project<Unbox<T>, Record<A, AggregateValue | null>>>;
  sum(column: DeclaredColumn<Unbox<T>>, as?: string): this;
  sum<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, as?: string): this;
  avg<A extends string, C extends ColumnRef<Unbox<T>> = ColumnName<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, as: A): StrictAliasNarrowed<this, T, A, Project<Unbox<T>, Record<A, AggregateValue | null>>>;
  avg(column: DeclaredColumn<Unbox<T>>, as?: string): this;
  avg<C extends ColumnRef<Unbox<T>>>(column: LiteralColumn<Unbox<T>, C>, as?: string): this;
  /** `condition` as the boolean column `alias` (`CASE WHEN ... THEN 1 ELSE 0 END`). */
  selectCondition(alias: string, condition: WhereFunction<T>): this;
  setAlias(alias: string): this;
  setTable(table: string, alias?: string): this;
  distinct(): this;
  /**
   * Locks the rows read until the transaction ends (`SELECT ... FOR UPDATE`).
   * PostgreSQL rejects it with DISTINCT, GROUP BY, aggregates or the nullable side of an outer join
   * (a belongsTo populate is a LEFT JOIN). Relations loaded by separate queries are not locked.
   */
  forUpdate(): this;
  /**
   * Takes a shared lock on the rows read until the transaction ends. On MySQL it also sees rows committed after the
   * transaction's snapshot; on PostgreSQL REPEATABLE READ and SERIALIZABLE it sees only the snapshot, so a row another
   * transaction committed after the snapshot is not returned. Same PostgreSQL restrictions and relation caveat as
   * `forUpdate()`. `supportsRowLocks(driver)` tells whether the connection has a row lock clause.
   */
  forShare(): this;
  get RowLock(): RowLockMode | undefined;
  /** @spinajs copy */
  clone(owner?: IOrmRelation): this;

  /**
   * The outer builder this query is correlated to when it is the sub-select of a correlated
   * EXISTS, or `undefined` otherwise. Rebound by `clone()` so a cloned query correlates
   * against itself rather than against the query it was cloned from.
   */
  get CorrelationSource(): IWhereBuilder<any> | undefined;

  /**
   * Marks this query as the correlated sub-select of `builder`.
   */
  correlateWith(builder: IWhereBuilder<any> | undefined): this;

  /**
   * Includes soft-deleted rows (@SoftDelete models) that are excluded by default.
   */
  withDeleted(): this;

  /**
   * Includes archived rows (@Archived models) that are excluded by default.
   */
  withArchived(): this;

  /**
   * Returns true/false if query result exists in db
   */
  resultExists(): Promise<boolean>;

  // A nullish relation is a no-op, so routes with an optional `include` param
  // can pass it straight through.
  populate<P extends PopulatePath<Unbox<T>>>(relation: P, callback?: (this: ISelectQueryBuilder<RelationTarget<Unbox<T>, Head<P>>[]>, relation: IOrmRelation) => void): Narrowed<this, T, WithPopulated<Unbox<T>, P>>;
  populate<_R = this>(relation: Constructor<ModelBase>): this;
  populate<R = this>(relation?: PopulateName<Unbox<T>> | PopulateName<Unbox<T>>[] | null, callback?: (this: ISelectQueryBuilder<R>, relation: IOrmRelation) => void): this;
  populate<R = this>(relation: PopulateTree<Unbox<T>>, callback?: (this: ISelectQueryBuilder<R>, relation: IOrmRelation) => void): this;
  asRaw<T>(): Promise<T>;
  /**
   * Returns all records. Its for type castin when using with scopes mostly.
   */
  all(): Promise<T>;

  /**
   * The rows of the query, hydrated and populated one batch at a time. Leaving the loop early releases the cursor.
   * A driver without a cursor pages by keyset instead, which needs an `order()` and a primary key.
   */
  stream(options?: IStreamOptions): AsyncIterable<Unbox<T>>;

  /**
   * One keyset page: `options.orderBy` plus the primary key, `limit` rows past `after` or before `before`.
   * The query must not carry its own `order()`, `take()`, `skip()` or `first()`.
   */
  // Spelled out instead of IKeysetPageOptions<Unbox<T>>: through the interface, TypeScript relates two builders' options by
  // their row types, which a populated row fails against the model's; the inline shape compares only the column names.
  paginate(options: { orderBy: Array<[DeclaredColumn<Unbox<T>>, 'asc' | 'desc']>; limit: number; after?: string; before?: string }): Promise<KeysetPage<Unbox<T>>>;

  /** Reads this select from the primary even where the connection has read replicas. */
  onPrimary(): this;

  mergeBuilder(builder: ISelectQueryBuilder, includeStatements?: boolean): void;

  /** Appends `builder`'s relations and result middlewares to this query's. */
  mergeRelations(builder: ISelectQueryBuilder): void;

  /** Merges `builder`'s joins, and the WHERE statements `filter` keeps as one AND group an `orWhere()` cannot widen this query through. */
  mergeStatementsAsGroup(builder: ISelectQueryBuilder, filter: (statement: IQueryStatement) => boolean): void;

  /** Wraps the WHERE statements this query has so far into one AND group, so that an OR among them cannot widen a condition added afterwards. */
  groupWhere(): this;
}

export interface ICompilerOutput {
  expression: string | null;
  bindings: any[] | null;
}

export interface IStreamOptions {
  /** Rows hydrated, and relations populated, per round. Default 500. */
  batchSize?: number;
}

export interface KeysetPage<R> {
  items: R[];
  /** Cursor for `after`, or null on the last page. */
  next: string | null;
  /** Cursor for `before`, or null on the first page. */
  previous: string | null;
}

export interface IKeysetPageOptions<M> {
  /** The primary key is appended as the tie-breaker. Order columns must be NOT NULL. */
  orderBy: Array<[DeclaredColumn<M>, 'asc' | 'desc']>;
  limit: number;
  after?: string;
  before?: string;
}

export interface IQueryCompiler {
  compile(): ICompilerOutput | ICompilerOutput[];
}

export interface ILimitCompiler {
  limit(builder: ILimitBuilder<any>): ICompilerOutput;
}

export interface IGroupByCompiler {
  group(builder: IGroupByBuilder): ICompilerOutput;
}

export interface IRecursiveCompiler {
  recursive(builder: IWithRecursiveBuilder): ICompilerOutput;
}

export interface IColumnsCompiler {
  columns(builder: IColumnsBuilder): ICompilerOutput;
}

export interface IWhereCompiler {
  where(builder: IWhereBuilder<any>): ICompilerOutput;
}

export interface IHavingCompiler {
  having(builder: IWhereBuilder<any>): ICompilerOutput;
}

export interface IJoinCompiler {
  join(builder: IJoinBuilder): ICompilerOutput;
}

/**
 *  Definitions of query compiler are needed for DI resolving
 * ==========================================================
 */
/**
 * @deprecated Registered and resolved by nothing: a recursive query is compiled by the select compiler's `recursive()`
 * (extend the dialect's select compiler and register it as `SelectQueryCompiler`). Removed in 5.0.
 */
@NewInstance()
export abstract class RecursiveQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}
@NewInstance()
export abstract class SelectQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class JoinQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class IndexQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class LimitQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class ForeignKeyQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class DeleteQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class UpdateQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class InsertQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class OnDuplicateQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class TableQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput[] | ICompilerOutput;
}

@NewInstance()
export abstract class TruncateTableQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class TableCloneQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput[];
}

@NewInstance()
export abstract class EventQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class DropEventQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

/** Sets transaction-local session settings; a dialect without them registers one that throws `NotSupported`. */
@NewInstance()
export abstract class SessionSettingsQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class AlterTableQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput[];
}

@NewInstance()
export abstract class TableExistsCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

/** Compiles a `SchemaExistsQueryBuilder`: any row means the schema exists. */
@NewInstance()
export abstract class SchemaExistsCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

/** Compiles a `TablesInQueryBuilder`: one row per table or view, its name in the column `name`. */
@NewInstance()
export abstract class TablesInCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class DropTableCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class DropViewCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class CreateViewCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class CreatePolicyCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class DropPolicyCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class RowSecurityCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class CreateDatabaseCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class DropDatabaseCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}


@NewInstance()
export abstract class ColumnQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class AlterColumnQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class OrderByQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

/**
 * @deprecated Registered and resolved by nothing: `GROUP BY` is compiled by the select compiler's `group()`
 * (extend the dialect's select compiler and register it as `SelectQueryCompiler`). Removed in 5.0.
 */
@NewInstance()
export abstract class GroupByQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export abstract class RawSchemaQueryCompiler implements IQueryCompiler {
  public abstract compile(): ICompilerOutput;
}

/**
 * ==========================================================
 */

/**
 * A query middleware: hooks into one query builder's life. Every hook is optional.
 *
 * Registered for every builder (`@Injectable(QueryMiddleware)`, `DI.register(M).as(QueryMiddleware)`) or attached to
 * one (`builder.attachMiddleware(m)`); both kinds sit in one list sorted by `order`, attached after registered among
 * equal orders.
 *
 * Execution hooks:
 * - `afterQueryCreation` runs from the builder's CONSTRUCTOR, for registered middlewares only. The model and the
 *   query context are set; nothing the caller does afterwards has happened yet. It is the place to ADD a constraint
 *   and the wrong place to read the payload, which does not exist yet.
 * - `transactional` is asked with the completed builder, only when no transaction is in scope. When one answers
 *   true, the before hooks, the statement and the after hooks run inside one `driver.transaction()`.
 * - `beforeQueryExecution` runs once per execution, immediately before the driver call, with the query complete.
 * - `afterQueryExecution` runs right after the driver call (once per batch on a cursor stream), with the raw result.
 *
 * Result hooks, skipped by `asRaw()`:
 * - `afterQuery` transforms the raw rows (once per stream batch).
 * - `modelCreation` picks the model of a row; asked in reverse pipeline order (highest `order` first, among equal
 *   orders the last attached first), `null` falls through.
 * - `afterHydration` runs over the hydrated models, all middlewares in parallel.
 *
 * Build hook:
 * - `onJoin` runs for every table a select joins, each time the select's SQL is built (a `toDB()` print included).
 *
 * Relation middlewares are attached when the query compiles, normally after the before hooks; they have result hooks
 * only, so there is no before hook for them to miss.
 * A middleware that throws from any hook aborts the query.
 */
export interface IQueryMiddleware<T = unknown> {
  /** Position in the pipeline: lower runs first, ties keep registration order. authz scopes at 95 and 100, intl-orm translates at 1000. */
  order?: number;
  afterQueryCreation?(query: QueryBuilder): void;
  transactional?(query: QueryBuilder): boolean;
  beforeQueryExecution?(query: QueryBuilder): void | Promise<void>;
  afterQueryExecution?(query: QueryBuilder, result: unknown): void | Promise<void>;
  afterQuery?(data: T): T;
  modelCreation?(row: unknown): ModelBase | null;
  afterHydration?(models: ModelBase[]): Promise<unknown[] | void>;

  /**
   * Called for every table a select joins, each time the select's SQL is built: a to-one populate at any depth, a
   * join the caller wrote, a join inside a populate callback, a many-to-many target. Not called for a raw join, which
   * is SQL text, nor for the join of a recursive query to itself. Asked of the middlewares registered for the joined
   * model and table (see `forQueries`) and of those attached to the select. `join.on()` adds a condition to that join's ON.
   *
   * Synchronous, and it also runs when `toDB()` is called only to print a query. Decide what needs a database round
   * trip in `beforeQueryExecution` and keep the decision on the builder. A throw fails the build and so the query.
   *
   * @param join - the joined table and the select it is joined into
   */
  onJoin?(join: IQueryJoin): void;
}

/** @deprecated since 4.0: use `IQueryMiddleware`, every hook of which is optional. */
export type IBuilderMiddleware<T = unknown[]> = IQueryMiddleware<T>;

/**
 * The DI token of registered query middlewares, and a base class for them. See `IQueryMiddleware`.
 * `@Injectable(QueryMiddleware)` puts one into every builder; `@Injectable(QueryMiddleware, { when: forQueries({ ... }) })`
 * only into the builders, and the joins, of the models, tables and query methods the filter names.
 */
export abstract class QueryMiddleware implements IQueryMiddleware {
  public order = 0;

  afterQueryCreation?(query: QueryBuilder): void;
  transactional?(query: QueryBuilder): boolean;
  beforeQueryExecution?(query: QueryBuilder): void | Promise<void>;
  afterQueryExecution?(query: QueryBuilder, result: unknown): void | Promise<void>;
  afterQuery?(data: unknown): unknown;
  modelCreation?(row: unknown): ModelBase | null;
  afterHydration?(models: ModelBase[]): Promise<unknown[] | void>;
  onJoin?(join: IQueryJoin): void;
}

function notConverting(converter: ValueConverter, method: 'toDB' | 'fromDB'): MethodNotImplemented {
  const name = converter.constructor.name;
  return new MethodNotImplemented(`${name}.${method}() is not implemented: ${name} converts nothing itself; extend the driver's implementation of its base class instead, or implement both toDB() and fromDB()`);
}

export class ValueConverter implements IValueConverter {
  /**
   * Converts value to database type
   *
   * @param value - value to convert
   */
  public toDB(_value: any, _model: ModelBase<any>, _column: IColumnDescriptor, _options?: any, _dehydrateOptions?: IDehydrateOptions): any {
    throw notConverting(this, 'toDB');
  }

  /**
   * Converts value from database type eg. mysql timestamp to DateTime
   *
   * @param value - value to convert
   */
  public fromDB(_value: any, _rawData?: any, _options?: any): any {
    throw notConverting(this, 'fromDB');
  }
}

/**
 * Converter for DATETIME field (eg. mysql datetime)
 */
export class DatetimeValueConverter extends ValueConverter { }

/**
 * The database's current instant as an SQL expression of the dialect, comparable with the datetime
 * columns the ORM creates. Each driver registers its own.
 */
export abstract class NowExpression {
  public abstract sql(): string;
}

/**
 * Converter for TIME field ( eq. mysql datetime into timespan HH:MM:SS )
 */
export class TimeValueConverter extends ValueConverter { }

/**
 * Convert 0/1 to boolean ( mysql, sqlite etc.  use 0/1 for boolean fields and tinyint/bit types )
 */
export class BooleanValueConverter extends ValueConverter { }

/**
 * Converter for set field (eg. mysql SET)
 */
export class SetValueConverter extends ValueConverter { }

@Singleton()
export abstract class TableAliasCompiler {
  public abstract compile(builder: QueryBuilder, tbl?: string): string;
}

export interface IUniversalConverterOptions {
  TypeColumn: string;
}

/**
 * base class for select & where builder for defining scopes
 */
export abstract class QueryScope { }

/** The foreign key a `BelongsTo` relation decides for the row, `undefined` when it decides none. */
function belongsToKey(model: ModelBase<unknown>, relation: IRelationDescriptor): { value: unknown } | undefined {
  const holder: unknown = Reflect.get(model, relation.Name);
  const target: unknown = holder !== null && typeof holder === 'object' ? Reflect.get(holder, 'Value') : undefined;

  if (target !== null && typeof target === 'object') {
    // The join column, not the target's own primary key: @BelongsTo may name another one.
    return { value: Reflect.get(target, relation.PrimaryKey) };
  }

  const column: unknown = Reflect.get(model, relation.ForeignKey);
  if (column !== null && column !== undefined) {
    // Never attached, or populate() found no row for the key the row carries: the raw column is the value. Without
    // this, InsertOrUpdate emits the FK as an empty binding and orphans the row.
    return { value: column };
  }

  // Detached: attach(null) cleared the relation and the column, and that is what a detach means for the row.
  return holder && target === null ? { value: null } : undefined;
}

/**
 * The columns of `descriptor`'s own table that its relations write: a belongs-to's key and a recursive relation's parent
 * key. A has-many or many-to-many names a column of the other table, which may share a name with a column here ( `Id` ).
 */
export function relationKeyColumns(descriptor: IModelDescriptor): Set<string> {
  return new Set([...descriptor.Relations.values()].filter(writesOwnKey).map((r) => r.ForeignKey));
}

function writesOwnKey(relation: IRelationDescriptor): boolean {
  return relation.Type === RelationType.One || relation.Recursive;
}

export abstract class ModelToSqlConverter {
  public abstract toSql(model: ModelBase<unknown>): unknown;

  /**
   * The value of every foreign-key column a relation of `model` manages, each through the column's converter. The
   * column loop of `toSql()` leaves these columns out, so a driver's converter writes them from here.
   */
  protected relationForeignKeys(model: ModelBase<unknown>): Record<string, unknown> {
    const descriptor = model.ModelDescriptor!;
    const keys: Record<string, unknown> = {};

    for (const relation of [...descriptor.Relations.values()].filter(writesOwnKey)) {
      const decided = relation.Type === RelationType.One ? belongsToKey(model, relation) : undefined;
      if (decided) {
        keys[relation.ForeignKey] = columnToDb(descriptor, relation.ForeignKey, decided.value, model);
      }

      // A recursive relation usually has no @BelongsTo, only a @HasMany, so its raw column is the value.
      if (relation.Recursive) {
        keys[relation.ForeignKey] = columnToDb(descriptor, relation.ForeignKey, Reflect.get(model, relation.ForeignKey), model);
      }
    }

    return keys;
  }
}

export abstract class ObjectToSqlConverter {
  public abstract toSql(model: unknown, descriptor: IModelDescriptor): unknown;
}


export interface IFillOptions {
  /** Take `@Guarded()` columns and relations too. */
  withGuarded?: boolean;
}

export interface IDehydrateOptions {
  /**
   * Fields to not include in dehydrate
   */
  omit?: string[];

  /**
   * Should skip null values in dehydrate
   */
  skipNull?: boolean;

  /**
   * Should skip undefined values in dehydrate
   */
  skipUndefined?: boolean;

  /**
   * Should skip empty arrays in dehydrate
   */
  skipEmptyArray?: boolean;

  /**
   * Do not throw error if model has nullable fields and they are not set
   */
  ignoreNullable?: boolean;

  /**
   * Datetime format to use when dehydrate DateTime fields
   * - iso - ISO 8601 format
   * - sql - SQL format (YYYY-MM-DD HH:MM:SS)
   * - unix - Unix timestamp (seconds since epoch)
   */
  dateTimeFormat?: 'iso' | 'sql' | 'unix';
}

/** What a join reads: the joined table, the alias its columns are read under, and its model when it names one. */
export interface IJoinedTable {
  readonly table: string | undefined;
  readonly alias: string | undefined;
  readonly model: Constructor<ModelBase> | undefined;
}

/** The query middlewares one SQL build asked for its joins, per joined model and table. */
export type JoinMiddlewareLists = Map<Constructor<ModelBase> | undefined, Map<string, readonly IQueryMiddleware[]>>;

/** A table a select joins, as the SQL being built names it. */
export interface IJoinDescription {
  readonly table: string;
  /** The alias the joined columns are read under. */
  readonly alias: string;
  /** The model the join names (`leftJoin(Model)`, a join by relation name). A to-one populate names its target through `relation`. */
  readonly model: Constructor<ModelBase> | undefined;
  readonly method: JoinMethod;
  /** The relation the join follows: a to-one populate, or a join by relation name or related model. */
  readonly relation: IRelationDescriptor | undefined;
}

/** What `QueryMiddleware.onJoin()` receives. */
export interface IQueryJoin extends IJoinDescription {
  /** The select whose SQL is being built. */
  readonly query: QueryBuilder;
  /**
   * True when this build is the compile of a statement a driver is about to run (`driver.execute(builder)`,
   * `driver.executeStream(builder)`), also for a sub-select or a recursive member compiled inside it. False when
   * `toDB()` was called by anyone else: to print a query, or by `stream()` on its source before the pages run, and
   * for a select written into a view, a table clone or an event.
   */
  readonly executing: boolean;
  /**
   * ANDs `condition` with the rest of this join's ON, in brackets of its own, so an `orWhere` inside it cannot leave
   * them. `this` is a where builder on the joined table: a column name is qualified with the join's alias.
   */
  on(condition: WhereFunction<unknown>): void;
}

export interface IJoinStatementOptions<R = ModelBase> {

  /**
   * Query builder that is creating this join
   */
  builder?: ISelectQueryBuilder;

  /**
   * Join method eg. inner, left, right
   */
  method?: JoinMethod;

  /**
   * Joined table name if not using model
   */
  joinTable?: string;

  /**
   * Join table alias if not using model
   */
  joinTableAlias?: string;

  /**
   * Join table foreign key ( eg. users.id = posts.user_id -> user_id is foreign key )
   */
  joinTableForeignKey?: string;

  /**
   * Joined model. Is used - it searches for relation between source model & joined model
   * and extract all needed data
   */
  joinModel?: Constructor<ModelBase>;

  /**
   * 
   */
  sourceModel?: Constructor<ModelBase>;

  /**
   * Source model - model that is creating this join
   * If not using builder or raw query
   */
  sourceTableAlias?: string;
  /**
   * Source table primary key ( eg. users.id = posts.user_id -> id is primary key )
   * If not using model, its needed to set this property
   */
  sourceTablePrimaryKey?: string;

  /** Source table database if not using builder */
  sourceTableDatabase?: string;

  /** Join table database if not using model */
  joinTableDatabase?: string;

  joinTableDriver?: OrmDriver;

  /**
   * Raw query join
   */
  query?: RawQuery;

  /**
   * Optional callback to further modify join query ( wheres )
   * 
   * @param this callback context is where builder for this join. It will preseve aliases etc.
   */
  callback?: ((this: IWhereBuilder<R>) => void) | Lazy<(this: ISelectQueryBuilder<R>) => void>;

  /**
   *
   * Optional callback to modify whole join query builder
   *
   * @param this callback context is select query builder for this join
   * @returns
   */
  queryCallback?: (this: ISelectQueryBuilder<R>) => void;

  // prebuilt statements appended to the JOIN ON clause ( AND-joined ) - used by relations
  // to keep whereOnJoin() conditions out of the parent query WHERE
  onStatements?: IQueryStatement[];

  /** The relation this join follows; `QueryMiddleware.onJoin()` reads it. */
  relation?: IRelationDescriptor;

  // joins added inside a populate callback, emitted NESTED inside this join's parens:
  // `LEFT JOIN ( relation_table AS alias INNER JOIN other ON ... ) ON ...`. Flattened into
  // the parent FROM they would filter parent rows - an INNER JOIN there drops every parent
  // whose relation misses, exactly what a relation constraint must never do.
  nestedJoins?: IQueryStatement[];
}

export interface ITransaction {
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

/**
 * SQL standard transaction isolation levels. Which of these a driver actually honours is
 * declared per driver in `OrmDriver.SupportedIsolationLevels`; requesting one that is not
 * listed is rejected rather than silently ignored.
 */
export type IsolationLevel = 'READ UNCOMMITTED' | 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

export interface ITransactionOptions {
  /**
   * Isolation level for the outermost transaction. Ignored by nested calls, which map onto
   * savepoints inside the enclosing transaction and therefore inherit its isolation.
   */
  isolation?: IsolationLevel;
}

/**
 * Canonicalizes `(model constructor, primary key)` to one instance for the duration of a
 * `save()` graph walk or a transaction. See `IdentityMap` in `identity-map.ts`.
 */
export interface IIdentityMap {
  get(model: Constructor<ModelBase>, pk: unknown): ModelBase | undefined;
  has(model: Constructor<ModelBase>, pk: unknown): boolean;
  /** Registers `model`, returning the canonical instance for its identity. */
  add(model: ModelBase): ModelBase;
  readonly Size: number;
  clear(): void;
}

/**
 * One level of a transaction: the outermost transaction or one savepoint. Owned by `Transactions`: one savepoint at a
 * time is open on a level, and while it is open the level's other statements and savepoints wait, in arrival order.
 */
export interface ITransactionLevel {
  readonly transaction: ITransactionContext;

  /** The level this savepoint was taken from; absent on the outermost level. */
  readonly parent?: ITransactionLevel;

  /** A savepoint taken from this level is open. */
  held: boolean;

  /** Statements and savepoints waiting for that savepoint to end, in arrival order. */
  readonly waiting: { readonly savepoint: boolean; readonly resume: () => void }[];

  /** Statements of this level that started and have not settled. */
  readonly running: Set<Promise<unknown>>;

  /** `afterCommit` callbacks queued inside this savepoint, dropped when it rolls back. Empty on the outermost level. */
  readonly queued: (() => void | Promise<void>)[];

  /** Set in the step that sends this savepoint's end statement; a statement its async path issues later belongs to the nearest enclosing open level. */
  ended?: boolean;

  /** The warning timer of the current hold, armed while work waits; owned by `Transactions`. */
  watch?: NodeJS.Timeout;
}

/**
 * Per-transaction state carried through `AsyncLocalStorage`.
 *
 * `connection` is the driver's own connection handle type and is absent for drivers with a
 * single shared handle (SQLite). `depth` counts savepoints taken so far, 0 at the outermost
 * transaction; it is used to mint unique savepoint names.
 */
export interface ITransactionContext {
  connection?: unknown;
  depth: number;

  /**
   * Identity map shared by every `save()` that runs inside this transaction. Created lazily
   * by the first `save()` and discarded with the context, so nothing survives the commit.
   */
  IdentityMap?: IIdentityMap;

  /** Callbacks queued by `Transactions.afterCommit`, run after the outermost commit. Owned by `Transactions`. */
  afterCommit?: (() => void | Promise<void>)[];

  /** Tables written in this transaction, lower-cased, `'*'` for a write that named none. Owned by `Transactions`: `recordWrite()` appends, `writtenTables()` reads. */
  WrittenTables?: string[];

  /** The outermost level of this transaction, created by `Transactions` on first use. */
  level?: ITransactionLevel;

  /** Set when the outermost transaction ended. Promises started inside it keep this context; it no longer names a transaction. */
  ended?: boolean;

  /** Set as the outermost COMMIT or ROLLBACK is sent; work that reaches the driver from then on is late. */
  ending?: boolean;

  /** Settles once `ended` is set: late work waits for it before running outside the transaction. Owned by `Transactions`. */
  end?: Promise<void>;
}

export type RowLockMode = 'update' | 'share';

/** SQL text with its `?` bindings, built by the `sql` tagged template. `R` is the row the statement returns; only the type checker reads it. */
export interface SqlFragment<R = unknown> {
  readonly sql: string;
  readonly bindings: readonly unknown[];
  readonly __row?: R;
}

/** Options of `deleteChunked`. */
export interface DeleteChunkedOptions {
  /** Extra condition every delete also checks. */
  readonly where?: WhereFunction<unknown>;
  /** Values per statement; default `IN_CHUNK`, or fewer when the driver binds fewer. */
  readonly size?: number;
}

/** Options of `purgeBatch`. */
export interface PurgeBatchOptions {
  readonly table: string;
  /** A unique column: the batch is selected by it, ordered by it, and deleted by it. */
  readonly key: string;
  /** The rows to purge; checked again by the delete, so a row that stopped matching in between stays. */
  readonly where: WhereFunction<unknown>;
  /** Default 500. */
  readonly limit?: number;
}
