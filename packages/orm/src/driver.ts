import { Log } from '@spinajs/log-common';
/* eslint-disable prettier/prettier */
import { ModelToSqlConverter, NowExpression, ObjectToSqlConverter, SchemaExistsCompiler, TablesInCompiler } from './interfaces.js';
import type { IColumnDescriptor, IDriverOptions, IPoolOptions, ISupportedFeature, IsolationLevel, ITransactionContext, ITransactionOptions } from './interfaces.js';
import { SyncService, DI, Container, Autoinject } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { UpdateQueryBuilder, SelectQueryBuilder, IndexQueryBuilder, DeleteQueryBuilder, InsertQueryBuilder, SchemaQueryBuilder, TruncateTableQueryBuilder, RawQuery, SchemaExistsQueryBuilder, TablesInQueryBuilder } from './builders.js';
import type { Builder } from './builders.js';
import type { SessionSettings } from './session-settings.js';
import { Int64ValueConverter, JsonValueConverter, StandardModelToSqlConverter, StandardObjectToSqlConverter, UniversalValueConverter, UuidConverter } from './converters.js';
import { NotSupported } from '@spinajs/exceptions';
import { OrmConnectionRemoved, StreamNotSupported } from './exceptions.js';
import { SqlExpressions } from './expressions.js';
import { IdentifierQuoter } from './quoting.js';
import type { IntervalUnit } from './expressions.js';
import { MigrationLock, TableMigrationLock } from './migration-lock.js';
import { SchemaOperations } from './schema-operations.js';
import type { ISchemaDrop, SchemaDropResult } from './schema-operations.js';
import { TableKeyOperations } from './table-key-operations.js';
import { Transactions } from './transactions.js';
import type { ITransactionHooks } from './transactions.js';
import { backoffDelay, ConnectionState, delay, isRetryableErrorCode } from './resilience.js';
import type { IConnectionResilienceOptions } from './resilience.js';
import { ORM_METRIC_KEY_ACQUIRE_SECONDS, ORM_METRIC_KEY_CONNECTION_STATE, ORM_METRIC_KEY_POOL_IN_USE, ORM_METRIC_KEY_POOL_SIZE, ORM_METRIC_KEY_POOL_WAITING, ormGauge, ormHistogram, ormMetrics } from './metrics.js';
import type { IPoolMetrics } from './metrics.js';
import type { LiveForeignKey, LiveIndex } from './introspection.js';
import type { QueryPlan } from './explain/types.js';
import './hydrators.js';
import './dehydrators.js';

// Lane S imports these from '../introspection.js'; this keeps '../driver.js' valid for them too ( review 2.1 ).
export type { LiveForeignKey, LiveIndex } from './introspection.js';

/**
 * Body of a transaction. Whatever it resolves with becomes the result of `transaction()`.
 */
export type TransactionCallback<R = any> = (driver: OrmDriver) => Promise<R>;

const STATE_CHANGE_TEMPLATE = 'connection ${connection} is ${state} (was ${previousState})';

export abstract class OrmDriver<T extends IDriverOptions = IDriverOptions> extends SyncService {
  /**
   * Connection options
   */
  public Options: T = {
    AliasSeparator: '$',
    Driver: 'unknown',
    Name: 'orm-driver',
    DefaultConnection: false,
  } as T;

  public Container: IContainer;

  @Autoinject()
  protected RootContainer: Container;

  public Log: Log;

  /**
   * Isolation levels this driver honours. Empty by default: a driver that declares nothing
   * rejects every explicitly requested isolation level rather than quietly ignoring it.
   */
  public readonly SupportedIsolationLevels: IsolationLevel[] = [];

  /**
   * JSON-schema shapes for SQL types this driver hands back as something other than what
   * @spinajs/orm's shared map assumes, keyed by the same `IColumnDescriptor.Type` string.
   * Applied only to the RESPONSE schema - what a client may send is unaffected.
   *
   * Empty by default, because "how does this type arrive in JS" is a driver fact and only
   * the driver knows it: mysql2 returns DECIMAL as a string ( decimalNumbers off, so values
   * above 2^53 keep the precision DECIMAL exists for ), while tedious and sqlite return
   * numbers. Encoding any one of those answers in the shared map makes the generated
   * documentation lie for every other driver.
   */
  public readonly ResponseSchemaTypes: Readonly<Record<string, unknown>> = {};

  /** Most bound parameters one statement may carry. Drivers set their server's limit. */
  public readonly MaxBindings: number = Number.POSITIVE_INFINITY;

  /** Most rows one `INSERT … VALUES` may list. Drivers set their server's limit. */
  public readonly MaxInsertRows: number = Number.POSITIVE_INFINITY;

  /**
   * Read by `Transactions`: whether work from an ended transaction's async context may take a transaction of its own (a nested `transaction()`,
   * a statement under session settings) and run `afterCommit` callbacks at once. A driver whose client refuses a
   * request on a finished transaction (mssql) answers `false`, so that refusal stands.
   */
  protected readonly ReroutesEndedTransaction: boolean = true;

  private _ansiQuotedIdentifiers: boolean | undefined;

  /** Whether `"name"` is an identifier on this connection (postgres) and not a string, as in MySQL's default mode. */
  public ansiQuotedIdentifiers(): boolean {
    if (this._ansiQuotedIdentifiers === undefined) {
      // a driver built outside DI (a test double) has no container and no quoter
      const quoter = this.Container?.hasRegistered(IdentifierQuoter) ? this.Container.resolve<IdentifierQuoter>(IdentifierQuoter) : undefined;
      this._ansiQuotedIdentifiers = quoter?.quote('x').startsWith('"') === true;
    }

    return this._ansiQuotedIdentifiers;
  }

  /**
   * Plans a single read statement without running it. Optional: the slow-query capture records
   * statements of a driver without it, with no plan. Runs outside the ambient transaction, so on a
   * driver without concurrent transactions (sqlite without a read pool, PGlite) it cannot run until
   * an open transaction ends: never await it inside one. `rawSql` says whether the statement holds
   * caller-written SQL (`ExecutedStatement.rawSql`); a driver must refuse such text that
   * `isExplainable` rejects, and absent, the text counts as caller-written.
   */
  public explain?(sql: string, bindings: unknown[], rawSql?: boolean): Promise<QueryPlan>;

  constructor(options: T) {
    super();
    this.Options = Object.assign(this.Options, options);
  }

  /**
   * Executes query on database
   *
   * @param stmt - query string or query objects that is executed in database
   * @param params - binding parameters
   * @param context - query context to optimize queries sent to DB
   */
  //public abstract execute(stmt: string | object, params: any[], context: QueryContext): Promise<any[] | any>;
  public abstract execute(builder: Builder<any>): Promise<any[] | any>;

  /**
   * The rows of one select, read from a server-side cursor. Drivers that set `supportedFeatures().streaming`
   * override it; `SelectQueryBuilder.stream()` pages by keyset on the others.
   */
  public executeStream(_builder: Builder<any>, _options: { batchSize: number }): AsyncIterable<unknown> {
    throw new StreamNotSupported(`driver ${this.Options.Driver} cannot stream rows`);
  }

  /**
   * Whether `stream()` may hold a cursor now. Not inside a transaction, whose connection the cursor would hold, and not
   * under session settings: they are transaction-local, and a cursor runs outside one.
   */
  public async canStreamNatively(): Promise<boolean> {
    const opening = this.opened();
    if (opening !== undefined) {
      await opening;
    }

    return this.supportedFeatures().streaming === true && this.Transactions.InScope === undefined && (await this.Transactions.sessionSettings()) === undefined;
  }

  /**
   * Whether `other` is this connection or another one of the same server under one login ( equal
   * `SharedServer`, same driver ): a statement on one can name the other's tables by its `Database`.
   */
  public sharesServerWith(other: OrmDriver): boolean {
    if (other === this) {
      return true;
    }

    return !!this.Options.SharedServer && other.Options.SharedServer === this.Options.SharedServer && other.Options.Driver === this.Options.Driver;
  }

  /**
   * Checks if database is avaible
   * @returns false if cannot reach database
   */
  public abstract ping(): Promise<boolean>;

  /**
   * Connects to database
   * @throws OrmException if can't connec to to database
   */
  public abstract connect(): Promise<OrmDriver>;

  /**
   * Disconnects from database
   */
  public abstract disconnect(): Promise<OrmDriver>;

  private _deferred: { prepare?: (options: IDriverOptions) => Promise<IDriverOptions> } | undefined;

  private _opening: Promise<void> | undefined;

  private _isOpen = false;

  private _closing: Promise<void> | undefined;

  private _retired = false;

  private _inFlight = 0;

  private _lastUse = 0;

  /** Bumped by every close: an open that started before it must not mark the connection open or reset a newer open. */
  private _generation = 0;

  /**
   * Makes this a connection that opens on first use: `connect()` runs before its first statement or transaction, after
   * `prepare`, whose result is merged into `Options`. `Orm.addConnection()` calls it before it hands the driver out.
   */
  public deferConnect(prepare?: (options: IDriverOptions) => Promise<IDriverOptions>): void {
    this._deferred = { prepare };
    this._lastUse = Date.now();
  }

  /** Added at run time (`deferConnect()` was called): it opens on first use and may be closed or removed. */
  public get Deferred(): boolean {
    return this._deferred !== undefined;
  }

  /** No statement and no outermost transaction of a deferred connection is running. */
  public get Idle(): boolean {
    return this._inFlight === 0;
  }

  /** When a deferred connection was registered, or last started or finished a statement: epoch milliseconds. */
  public get LastUse(): number {
    return this._lastUse;
  }

  /** `undefined` for a connection opened at boot; otherwise settles once the pool is open. */
  protected opened(): Promise<void> | undefined {
    if (this._deferred === undefined) {
      return undefined;
    }

    if (this._retired) {
      return Promise.reject(this._removed());
    }

    this._lastUse = Date.now();
    return (this._opening ??= this._open(this._deferred));
  }

  private _removed(): OrmConnectionRemoved {
    return new OrmConnectionRemoved(`connection ${this.Options.Name} was removed; look the connection up again`, this.Options.Name);
  }

  private async _open(deferred: { prepare?: (options: IDriverOptions) => Promise<IDriverOptions> }): Promise<void> {
    const generation = this._generation;
    try {
      await this._closing;
      if (deferred.prepare) {
        Object.assign(this.Options, await deferred.prepare(this.Options));
      }
      await this.connect();
      if (generation === this._generation) this._isOpen = true;
    } catch (err) {
      if (generation === this._generation) this._opening = undefined;
      throw err;
    }
  }

  private async _tracked<R>(run: () => Promise<R>): Promise<R> {
    const done = this.trackUse();
    try {
      return await run();
    } finally {
      done();
    }
  }

  /** Counts a long-running read (a cursor) as use of a deferred connection until the returned function is called. */
  protected trackUse(): () => void {
    if (this._deferred === undefined) return () => undefined;
    this._inFlight++;
    return () => {
      this._inFlight--;
      this._lastUse = Date.now();
    };
  }

  /**
   * Runs `run` once a deferred connection is open and counts it as use. An open connection starts `run` in this turn, as
   * a boot connection does, so statement order and savepoint turns hold.
   */
  private _whenOpen<R>(run: () => Promise<R>): Promise<R> {
    const opening = this.opened();
    if (opening === undefined) {
      return run();
    }

    // retire() may have run while this waited for the open
    return this._tracked(() => (this._isOpen ? run() : opening.then(() => (this._retired ? Promise.reject(this._removed()) : run()))));
  }

  /**
   * Closes a deferred connection nothing has used for `idleMs`; its next statement opens it again. Resolves with
   * whether it closed. A connection opened at boot is never closed here.
   */
  public async closeIfIdle(idleMs: number, now: number = Date.now()): Promise<boolean> {
    const opening = this._opening;
    if (opening === undefined || this._inFlight > 0 || now - this._lastUse < idleMs) {
      return false;
    }

    this._opening = undefined;
    this._isOpen = false;
    this._generation++;
    this._closing = opening
      .then(() => this.disconnect())
      .then(
        () => undefined,
        (err: unknown) => {
          this.Log?.warn({ error: err, connection: this.Options.Name }, 'closing the idle connection ${connection} failed');
        },
      );
    await this._closing;
    return true;
  }

  /** Ends a deferred connection for good: the pool closes and later statements on this driver are refused. */
  public async retire(): Promise<void> {
    this._retired = true;
    this._isOpen = false;
    this._generation++;
    const opening = this._opening;
    this._opening = undefined;
    await opening?.catch(() => undefined);
    await this._closing;
    await this.disconnect();
    this.Transactions.releaseStorage();
    // the root container keeps every child until the child is disposed; a driver built outside DI has none
    await this.Container?.dispose();
  }

  /**
   * Get list of supported features for this connection
   */
  public abstract supportedFeatures(): ISupportedFeature;

  /**
   * The table's columns, or `null` when the table does not exist. The declared type stays non-null so that callers
   * probing a table they created compile unchanged; `Orm.reloadTableInfo()` reads a missing table from the `null`.
   */
  public abstract tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]>;

  /** The table's indexes, primary key included, sorted by name. Absent on a driver that cannot read them. */
  public tableIndexes?(name: string, schema?: string): Promise<LiveIndex[]>;

  /** Whether the schema exists on this connection; on MySQL a schema is a database, on SQLite an attached database. */
  public async schemaExists(schema: string): Promise<boolean> {
    if (!this.Container?.hasRegistered(SchemaExistsCompiler)) {
      throw new NotSupported(`driver ${this.constructor.name} cannot tell whether a schema exists`);
    }

    const rows: unknown = await new SchemaExistsQueryBuilder(this.Container, this, schema);
    return Array.isArray(rows) && rows.length > 0;
  }

  /** Names of the tables and views in the schema, read in one statement; the connection's default schema when none is given. Empty when the schema does not exist. */
  public async tablesIn(schema?: string): Promise<ReadonlySet<string>> {
    if (!this.Container?.hasRegistered(TablesInCompiler)) {
      throw new NotSupported(`driver ${this.constructor.name} cannot list the tables of a schema`);
    }

    const rows: unknown = await new TablesInQueryBuilder(this.Container, this, schema);
    return new Set(Array.isArray(rows) ? rows.flatMap((row: { name?: unknown } | null) => (typeof row?.name === 'string' ? [row.name] : [])) : []);
  }

  /** The schemas this connection reads, in lookup order; on PostgreSQL its search path, `public` when it names none. */
  public schemas(): string[] {
    throw new NotSupported(`driver ${this.constructor.name} cannot list the schemas it reads`);
  }

  /** `options` changed so that a connection of this driver reads `schemas`, in that order; PGlite needs `Options.Shared` in them. */
  public optionsForSchemas(_schemas: readonly string[], _options: IDriverOptions = this.Options): IDriverOptions {
    throw new NotSupported(`driver ${this.constructor.name} cannot set the schemas a connection reads`);
  }

  /** The comment of the schema; null: it has none; undefined: it does not exist. */
  public async schemaComment(schema: string): Promise<string | null | undefined> {
    return await this.schemaOperations().comment(schema);
  }

  /** Creates the schema with `comment` in one transaction, so no reader sees it without the comment; refused when it exists. */
  public async createSchema(schema: string, comment: string): Promise<void> {
    await this.schemaOperations().create(schema, comment);
  }

  /** The statement that gives the schema `comment`, for an operator to run by hand. */
  public schemaCommentStatement(schema: string, comment: string): string {
    return this.schemaOperations().commentStatement(schema, comment);
  }

  /** Why the schema cannot be a schema of its own on this database; undefined when it can. */
  public schemaNameRefusal(schema: string): string | undefined {
    return this.schemaOperations().nameRefusal(schema);
  }

  /** Drops the schema and leaves an empty one of that name whose relations refuse every statement; see `SchemaOperations.drop()`. */
  public async dropSchema(schema: string, drop: ISchemaDrop): Promise<SchemaDropResult> {
    return await this.schemaOperations().drop(schema, drop);
  }

  protected schemaOperations(): SchemaOperations {
    if (!this.Container?.hasRegistered(SchemaOperations)) {
      throw new NotSupported(`driver ${this.constructor.name} cannot create, comment or drop schemas`);
    }

    return this.Container.resolve(SchemaOperations, [this]);
  }

  /** A transaction in which a schema change may rebuild a table other tables reference; a plain `transaction()` on a driver that registers no `TableKeyOperations`. */
  public schemaChangeTransaction<R>(run: () => Promise<R>): Promise<R> {
    if (!this.Container?.hasRegistered(TableKeyOperations)) return this.transaction(() => run());
    return this.Container.resolve(TableKeyOperations, [this]).schemaChangeTransaction(run);
  }

  /** The table's foreign keys, one entry per column. Absent on a driver that cannot read them. */
  public tableForeignKeys?(name: string, schema?: string): Promise<LiveForeignKey[]>;

  /** Whether the connection that runs migrations enforces foreign keys. Absent where that never stops a schema change. */
  public foreignKeysEnforced?(): Promise<boolean>;

  public resolve() {
    this.Log = DI.resolve(Log, [`orm-driver-${this.Options.Name}`]);
    this.Log.addVariable('orm-name', this.Options.Name);
    this.Log.addVariable('orm-host', this.Options.Host);
    this.Log.addVariable('orm-database', this.Options.Database);

    this.Container = this.RootContainer.child();
    this.Container.register(StandardModelToSqlConverter).as(ModelToSqlConverter);
    this.Container.register(StandardObjectToSqlConverter).as(ObjectToSqlConverter);
    this.Container.register(JsonValueConverter).as(JsonValueConverter);
    this.Container.register(UuidConverter).as(UuidConverter);
    this.Container.register(UniversalValueConverter).as(UniversalValueConverter);
    this.Container.register(Int64ValueConverter).as(Int64ValueConverter);
    this.Container.register(SqlExpressions).as(SqlExpressions);
    this.Container.register(TableMigrationLock).as(MigrationLock);
  }

  /**
   * Effective pool settings: `Pool.*` when given, then the deprecated `PoolLimit` for `Max`,
   * then the defaults. Resolved in one place so every driver agrees on what "unset" means.
   */
  protected resolvedPoolOptions(): Required<IPoolOptions> {
    const pool = this.Options.Pool ?? {};

    return {
      Min: pool.Min ?? 0,
      Max: pool.Max ?? this.Options.PoolLimit ?? 10,
      IdleTimeout: pool.IdleTimeout ?? 30000,
      AcquireTimeout: pool.AcquireTimeout ?? 10000,
    };
  }

  private _state: ConnectionState = ConnectionState.Disconnected;

  /**
   * Current connection lifecycle state.
   */
  public get State(): ConnectionState {
    return this._state;
  }

  /**
   * Records a state transition and logs it. Repeat transitions to the same state are ignored.
   *
   * @param lost - the connection went away rather than being closed by `disconnect()`; a lost one is logged at warn,
   * a closed one at debug. Ignored for every state other than `Disconnected`
   */
  protected setState(state: ConnectionState, lost = false): void {
    if (this._state === state) {
      return;
    }

    const previous = this._state;
    this._state = state;

    const fields = { connection: this.Options.Name, state, previousState: previous };
    if (state === ConnectionState.Connected) {
      this.Log.info(fields, STATE_CHANGE_TEMPLATE);
    } else if (state === ConnectionState.Degraded || (state === ConnectionState.Disconnected && lost)) {
      this.Log.warn(fields, STATE_CHANGE_TEMPLATE);
    } else if (state === ConnectionState.Disconnected) {
      this.Log.debug(fields, STATE_CHANGE_TEMPLATE);
    } else {
      this.Log.trace(fields, STATE_CHANGE_TEMPLATE);
    }
  }

  /**
   * Effective resilience settings with defaults applied.
   */
  protected resolvedResilienceOptions(): Required<IConnectionResilienceOptions> {
    const r = this.Options.Resilience ?? {};

    return {
      HealthCheckInterval: r.HealthCheckInterval ?? 30000,
      MaxRetries: r.MaxRetries ?? 5,
      RetryDelay: r.RetryDelay ?? 200,
      MaxRetryDelay: r.MaxRetryDelay ?? 5000,
    };
  }

  /**
   * True when the error means the transport died rather than the statement being wrong.
   * Drivers override to add dialect-specific codes.
   */
  protected isRetryableError(err: unknown): boolean {
    return isRetryableErrorCode(err);
  }

  /**
   * Runs `operation`, and on a retryable transport failure reconnects and retries with bounded
   * exponential backoff. Query errors propagate on the first attempt untouched.
   */
  protected async withReconnect<R>(operation: () => Promise<R>): Promise<R> {
    const { MaxRetries, RetryDelay, MaxRetryDelay } = this.resolvedResilienceOptions();
    let lastError: unknown;

    for (let attempt = 0; attempt <= MaxRetries; attempt++) {
      try {
        const result = await operation();
        this.setState(ConnectionState.Connected);
        return result;
      } catch (err) {
        if (!this.isRetryableError(err)) {
          throw err;
        }

        // a removed connection stays closed: nothing would ever close a pool opened here
        if (this._retired) {
          throw this._removed();
        }

        lastError = err;
        this.setState(ConnectionState.Degraded);

        if (attempt === MaxRetries) {
          break;
        }

        const wait = backoffDelay(attempt, RetryDelay, MaxRetryDelay);
        this.Log.warn({ error: err, connection: this.Options.Name, attempt: attempt + 1, maxRetries: MaxRetries, wait }, 'connection ${connection} lost; reconnect attempt ${attempt}/${maxRetries} in ${wait}ms');
        await delay(wait);

        try {
          this.setState(ConnectionState.Connecting);
          await this.connect();
        } catch (reconnectErr) {
          this.Log.warn({ error: reconnectErr, attempt: attempt + 1, connection: this.Options.Name }, 'reconnect attempt ${attempt} for ${connection} failed');
          this.setState(ConnectionState.Degraded);
        }
      }
    }

    this.setState(ConnectionState.Disconnected, true);
    throw lastError;
  }

  private _healthCheckTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Starts the periodic health probe. Replaces the single startup `ping()` — a connection that
   * was healthy at boot tells you nothing about a pool holding sockets to a database that has
   * since restarted. No-op when `Resilience.HealthCheckInterval` is 0. Idempotent.
   */
  public startHealthCheck(): void {
    const { HealthCheckInterval } = this.resolvedResilienceOptions();

    if (HealthCheckInterval <= 0 || this._healthCheckTimer !== null) {
      return;
    }

    this._healthCheckTimer = setInterval(() => {
      void this.runHealthCheck();
    }, HealthCheckInterval);

    // Never hold the process open just to probe a database.
    if (typeof (this._healthCheckTimer as any).unref === 'function') {
      (this._healthCheckTimer as any).unref();
    }
  }

  /**
   * Stops the periodic health probe. Idempotent.
   */
  public stopHealthCheck(): void {
    if (this._healthCheckTimer !== null) {
      clearInterval(this._healthCheckTimer);
      this._healthCheckTimer = null;
    }
  }

  /**
   * One health probe. A failed probe degrades the driver and attempts a single reconnect; it
   * never throws, because it runs on a timer with no caller to receive the error.
   */
  protected async runHealthCheck(): Promise<void> {
    this.publishPoolMetrics();

    let alive = false;

    try {
      alive = await this.ping();
    } catch {
      alive = false;
    }

    if (alive) {
      this.setState(ConnectionState.Connected);
      return;
    }

    this.setState(ConnectionState.Degraded);

    try {
      // The driver stays DEGRADED even when reconnecting succeeds: a fresh handle is not
      // evidence that queries work. Only the next successful probe promotes it back to
      // Connected — drivers whose own connect() verifies the link ( mysql takes and releases
      // a real connection ) set the state themselves.
      await this.connect();
    } catch (err) {
      this.Log.warn({ error: err, connection: this.Options.Name }, 'health check reconnect for ${connection} failed');
    }
  }

  /**
   * Point-in-time pool state. The base implementation reports an empty pool; drivers that own a
   * real pool override it. Must never throw — it runs on the health-check timer.
   */
  public poolMetrics(): IPoolMetrics {
    return { Size: 0, InUse: 0, Waiting: 0 };
  }

  /**
   * Pushes the current pool state and connection state to the shared `Metrics` registry from
   * `@spinajs/telemetry-common`. Nothing has to be wired for this to work — `Metrics` owns a
   * private registry and `@spinajs/telemetry`'s `/metrics` endpoint renders that same singleton.
   */
  public publishPoolMetrics(): void {
    try {
      const metrics = ormMetrics();

      if (!metrics) {
        return;
      }

      const labels = { connection: this.Options.Name };
      const pool = this.poolMetrics();

      ormGauge(metrics, ORM_METRIC_KEY_POOL_SIZE).set(labels, pool.Size);
      ormGauge(metrics, ORM_METRIC_KEY_POOL_IN_USE).set(labels, pool.InUse);
      ormGauge(metrics, ORM_METRIC_KEY_POOL_WAITING).set(labels, pool.Waiting);
      ormGauge(metrics, ORM_METRIC_KEY_CONNECTION_STATE).set(labels, this.State === ConnectionState.Connected ? 1 : 0);
    } catch (err) {
      // Telemetry must never break a connection. This runs first on every health tick, so a
      // registry that throws — or a driver built outside DI, as tooling and tests do — would
      // otherwise stop the probe that follows it from ever running.
      this.Log?.trace({ error: err, connection: this.Options.Name }, 'publishing pool metrics for ${connection} failed');
    }
  }

  /**
   * Records one pool-acquire wait, in SECONDS ( prometheus convention ). Drivers that own a real
   * pool call this from the acquire callback; keeping the prom-client objects behind this method
   * is what stops every driver from needing to know about `@spinajs/telemetry-common`. Never
   * throws, for the same reason `publishPoolMetrics` never throws.
   */
  public observeAcquireSeconds(seconds: number): void {
    try {
      const metrics = ormMetrics();

      if (!metrics) {
        return;
      }

      ormHistogram(metrics, ORM_METRIC_KEY_ACQUIRE_SECONDS).observe({ connection: this.Options.Name }, seconds);
    } catch (err) {
      this.Log?.trace({ error: err, connection: this.Options.Name }, 'observing pool acquire time for ${connection} failed');
    }
  }

  /**
   * Creates select query builder associated with this connection.
   * This can be used to execute raw queries to db without orm model layer
   */
  public select<T>(): SelectQueryBuilder<T> {
    return this.Container.resolve(SelectQueryBuilder, [this]) as SelectQueryBuilder<T>;
  }

  /**
   * Creates delete query builder associated with this connection.
   * This can be used to execute raw queries to db without orm model layer
   */
  public del<T>(): DeleteQueryBuilder<T> {
    return this.Container.resolve(DeleteQueryBuilder, [this]) as DeleteQueryBuilder<T>;
  }

  /**
   * Creates insert query builder associated with this connection.
   * This can be used to execute raw queries to db without orm model layer
   */
  public insert(): InsertQueryBuilder {
    return this.Container.resolve(InsertQueryBuilder, [this]);
  }

  /**
   * Truncates given table
   */
  public truncate(table: string): TruncateTableQueryBuilder {
    const b = this.Container.resolve(TruncateTableQueryBuilder, [this]);
    b.setTable(table);
    return b;
  }

  /**
   * Creates update query builder associated with this connection.
   * This can be used to execute raw queries to db without orm model layer
   */
  public update<T>(): UpdateQueryBuilder<T> {
    return this.Container.resolve(UpdateQueryBuilder, [this]);
  }

  /**
   * Creates schema query builder associated with this connection.
   * This can be use to modify database structure
   */
  public schema(): SchemaQueryBuilder {
    return this.Container.resolve(SchemaQueryBuilder, [this]);
  }

  /**
   * The database's current instant less `amount` units: `where('CreatedAt', '<', driver.ago(7, 'day'))`. Like `now()`,
   * computed by the database like `now()` (on PostgreSQL that is the start of the transaction), so an event body
   * re-evaluates it on every run. Validated by `SqlExpressions.ago()`.
   */
  public ago(amount: number, unit: IntervalUnit): RawQuery {
    return RawQuery.create(this.Container.resolve(SqlExpressions).ago(amount, unit));
  }

  /** The database's current instant: `where('expires_at', '>', driver.now())`, or `driver.now().Query` inside raw SQL. */
  public now(): RawQuery {
    return RawQuery.create(this.Container.resolve<NowExpression>(NowExpression).sql());
  }

  /**
   * The database's current instant in epoch milliseconds, read when the statement runs rather than when its transaction
   * began. Drivers implement it; the default throws `NotSupported`.
   */
  public async epochMillis(): Promise<number> {
    throw new NotSupported(`driver ${this.Options.Driver} cannot read the database time`);
  }

  /**
   * Creates index query builder associated with this connection.
   * This can be use to create table indexes
   */
  public index(): IndexQueryBuilder {
    return this.Container.resolve(IndexQueryBuilder, [this]);
  }

  /**
   * Opens a transaction and returns its per-transaction context. Drivers that pool connections
   * acquire one here and put it on the context; drivers with a single shared handle return a
   * context without a connection.
   */
  protected abstract _begin(options?: ITransactionOptions): Promise<ITransactionContext>;

  /**
   * Commits the transaction described by `ctx`.
   */
  protected abstract _commit(ctx: ITransactionContext): Promise<void>;

  /**
   * Rolls the transaction described by `ctx` back.
   */
  protected abstract _rollback(ctx: ITransactionContext): Promise<void>;

  /**
   * Takes a named savepoint inside the transaction described by `ctx`.
   */
  protected abstract _savepoint(ctx: ITransactionContext, name: string): Promise<void>;

  /**
   * Releases a named savepoint — the nested block succeeded and its changes fold into the
   * enclosing transaction.
   */
  protected abstract _releaseSavepoint(ctx: ITransactionContext, name: string): Promise<void>;

  /**
   * Discards everything done since a named savepoint, leaving the enclosing transaction intact.
   */
  protected abstract _rollbackToSavepoint(ctx: ITransactionContext, name: string): Promise<void>;

  /**
   * Releases whatever `_begin` acquired. Called exactly once per transaction, on every exit
   * path. A no-op for drivers that acquire nothing.
   */
  protected abstract _dispose(ctx: ITransactionContext): Promise<void>;

  private _transactions: Transactions | undefined;

  /**
   * The transactions of this connection. One service per driver, created on first use from `Container` (an engine
   * registers its subclass `.as(Transactions)` in `resolve()`), or directly for a driver built outside DI.
   */
  public get Transactions(): Transactions {
    // a driver built outside DI (a test double) has no container
    this._transactions ??= this.Container !== undefined ? this.Container.resolve(Transactions, [this, this._transactionHooks()]) : new Transactions(this, this._transactionHooks());
    return this._transactions;
  }

  private _transactionHooks(): ITransactionHooks {
    return {
      begin: (options) => this._begin(options),
      commit: (ctx) => this._commit(ctx),
      rollback: (ctx) => this._rollback(ctx),
      savepoint: (ctx, name) => this._savepoint(ctx, name),
      releaseSavepoint: (ctx, name) => this._releaseSavepoint(ctx, name),
      rollbackToSavepoint: (ctx, name) => this._rollbackToSavepoint(ctx, name),
      dispose: (ctx) => this._dispose(ctx),
      reroutesEndedTransaction: () => this.ReroutesEndedTransaction,
      whenOpen: <R>(run: () => Promise<R>): Promise<R> => this._whenOpen(run),
    };
  }

  /** Runs `cb` in a transaction of this connection; see `Transactions.run()`. */
  public transaction<R>(cb: TransactionCallback<R>, options?: ITransactionOptions): Promise<R> {
    return this.Transactions.run(cb, options);
  }

  // Delegates kept until the callers use `Transactions`; not async, so no microtask is added.
  public get CurrentTransaction(): ITransactionContext | undefined {
    return this.Transactions.Current;
  }

  public get TransactionInScope(): ITransactionContext | undefined {
    return this.Transactions.InScope;
  }

  protected outsideTransaction<R>(fn: () => R): R {
    return this.Transactions.outsideTransaction(fn);
  }

  public releaseTransactionStorage(): void {
    this.Transactions.releaseStorage();
  }

  protected sessionSettings(): Promise<SessionSettings | undefined> {
    return this.Transactions.sessionSettings();
  }

  public sessionSettingsInScope(): Promise<SessionSettings | undefined> {
    return this.Transactions.sessionSettings();
  }

  protected withSessionSettings<R>(run: () => Promise<R>): Promise<R> {
    return this.Transactions.withSessionSettings(run);
  }

  /**
   * Inside a transaction, keeps other writers off `table` until it ends; readers go on.
   * Drivers implement it; the default throws `NotSupported`.
   */
  public async lockTableShared(table: string): Promise<void> {
    throw new NotSupported(`driver ${this.Options.Driver} cannot lock table ${table}`);
  }

  protected assertInTransaction(operation: string): void {
    this.Transactions.assertInTransaction(operation);
  }

  public afterCommit(cb: () => void | Promise<void>): Promise<void> {
    return this.Transactions.afterCommit(cb);
  }

  public recordWrite(tables: readonly string[] | 'all'): void {
    this.Transactions.recordWrite(tables);
  }

  public writtenTables(): string[] | 'all' | undefined {
    return this.Transactions.writtenTables();
  }
}
