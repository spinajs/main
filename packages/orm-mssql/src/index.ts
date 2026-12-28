import { MsSqlSqlExpressions } from './expressions.js';
import { MsSqlClockQueryCompiler } from './clock.js';
import { ColumnMethodStatement, ConnectionState, DatetimeValueConverter, DefaultValueBuilder, ClockQueryCompiler, OrmException, DeleteQueryCompiler, SelectQueryCompiler, TableAliasCompiler, OnDuplicateQueryCompiler, OrderByQueryCompiler, TableQueryCompiler, ColumnQueryCompiler, InsertQueryCompiler, QueryContext, OrmDriver, TableExistsCompiler, LimitQueryCompiler, IDriverOptions, ISupportedFeature, IsolationLevel, ITransactionContext, ITransactionOptions, InSetStatement, InStatement, StartsWithStatement, IdentifierQuoter, TruncateTableQueryCompiler, CreateDatabaseCompiler, DropDatabaseCompiler, CreateViewCompiler, LiteralQuoter, EventQueryCompiler, DropEventQueryCompiler, DateTimeWrapper, DateWrapper, TextWrapper, ServerResponseMapper, DbServerResponse, AlterTableQueryCompiler, AlterColumnQueryCompiler, SqlExpressions, SqlDialect, MigrationLock, TableKeyOperations, Transactions, DefaultMigrationService, WhereStatement, JoinStatement, TableCloneQueryCompiler, SchemaExistsCompiler, TablesInCompiler, CatalogReader, IndexQueryCompiler } from '@spinajs/orm';
import { MsSqlTransactions } from './transactions.js';
import type { InsertQueryBuilder } from '@spinajs/orm';
import { MSSQL_SQL_DIALECT } from './sql-dialect.js';
export { MSSQL_SQL_DIALECT } from './sql-dialect.js';
import { Injectable, NewInstance } from '@spinajs/di';
import { IsoDatetimeValueConverter, SqlDriver, SqlTruncateTableQueryCompiler, UnsupportedEventQueryCompiler, UnsupportedDropEventQueryCompiler, RowQueue } from '@spinajs/orm-sql';
import mssql from 'mssql';
import { MsSqlTableExistsCompiler, MsSqlLimitCompiler, MsSqlOrderByCompiler, MsSqlTableQueryCompiler, MsSqlColumnQueryCompiler, MsSqlDefaultValueBuilder, MsSqlInsertQueryCompiler, MsSqlDeleteQueryCompiler, MsSqlSelectQueryCompiler, MsSqlTableAliasCompiler, MsSqlOnDuplicateQueryCompiler, MsSqlCreateDatabaseQueryCompiler, MsSqlDropDatabaseQueryCompiler, MsSqlCreateViewCompiler, MsSqlAlterTableQueryCompiler, MsSqlAlterColumnQueryCompiler, MsSqlTableCloneQueryCompiler, MsSqlSchemaExistsCompiler, MsSqlTablesInCompiler, MsSqlIndexQueryCompiler } from './compilers.js';
import { BracketIdentifierQuoter, MsSqlColumnMethodStatement, MsSqlDateTimeWrapper, MsSqlDateWrapper, MsSqlInSetStatement, MsSqlInStatement, MsSqlJoinStatement, MsSqlLiteralQuoter, MsSqlStartsWithStatement, MsSqlTextWrapper, MsSqlWhereStatement, msSqlEscapeIdentifier, connectionSchema, firstRowValue } from './statements.js';
import { mapMsSqlError } from './errors.js';
import { MsSqlMigrationLock } from './migration-lock.js';
import { MsSqlMigrationService } from './migration-service.js';
import { MsSqlTableKeyOperations } from './table-key-operations.js';
import { MsSqlCatalogReader } from './catalog-reader.js';
import { toNamedParameters } from './named-parameters.js';
import { keyValue, outputKeys } from './inserted-keys.js';

export * from './errors.js';
export { toNamedParameters } from './named-parameters.js';
export { MsSqlStartsWithStatement, MsSqlWhereStatement } from './statements.js';

export * from './expressions.js';
export * from './migration-lock.js';
export * from './migration-service.js';
export * from './table-key-operations.js';
export * from './catalog-reader.js';
export * from './transactions.js';
export { MsSqlClockQueryCompiler } from './clock.js';

export interface IMsSqlTransactionContext extends ITransactionContext {
  transaction: mssql.Transaction;
  /** Runs the savepoint statements only. A request keeps its declared parameters, so each statement gets a fresh one. */
  request: mssql.Request;
  /** Settles once the statement sent last is done. `mssql` refuses a request of a transaction while another one runs. */
  lastStatement?: Promise<unknown>;
}

const MSSQL_ISOLATION_LEVELS: Record<IsolationLevel, mssql.IIsolationLevel> = {
  'READ UNCOMMITTED': mssql.ISOLATION_LEVEL.READ_UNCOMMITTED,
  'READ COMMITTED': mssql.ISOLATION_LEVEL.READ_COMMITTED,
  'REPEATABLE READ': mssql.ISOLATION_LEVEL.REPEATABLE_READ,
  SERIALIZABLE: mssql.ISOLATION_LEVEL.SERIALIZABLE,
};


/**
 * An insert or upsert result. The batch's own row, with its count as `INSERTED`, is in its last result set: a trigger may
 * return result sets of its own before it. An upsert without that row (one without a model) resolves with its rows.
 */
function insertResultOf(result: mssql.IResult<unknown>, context: QueryContext): unknown {
  const sets: unknown[] = result.recordsets;
  const inserted: unknown = firstRowValue(sets.at(-1), 'INSERTED');
  if (typeof inserted !== 'number' && context === QueryContext.Upsert) return result.recordset;

  const keys = firstRowValue(sets.at(-1), 'KEYS_EXACT') === 1 ? sets.at(-2) : undefined;
  return {
    RowsAffected: typeof inserted === 'number' ? inserted : result.rowsAffected[0],
    LastInsertId: firstRowValue(typeof inserted === 'number' ? sets.at(-1) : sets[0], 'ID') ?? 0,
    Returning: [],
    ...(Array.isArray(keys) ? { InsertedKeys: keys } : {}),
  };
}

/** `executeOnDb` already shapes an insert result; MSSQL has no RETURNING rows to read keys from. */
export class MsSqlServerResponseMapper extends ServerResponseMapper {
  /**
   * The key the batch of a one-row insert or upsert output as `InsertedKeys`, for the row it inserted or updated. Several
   * rows have no known keys: SQL Server does not promise `OUTPUT` rows in `VALUES` order.
   */
  public insertedKeys(response: unknown, insert: InsertQueryBuilder): Array<Record<string, unknown>> | undefined {
    const keys = outputKeys(insert);
    const rows: unknown = typeof response === 'object' && response !== null ? Reflect.get(response, 'InsertedKeys') : undefined;
    // none: orIgnore() skipped the row; several: the MERGE condition matched several rows
    if (!keys || !Array.isArray(rows) || rows.length !== 1 || this.read(response).RowsAffected !== 1) return undefined;

    const key = keys.columns.map((c): [string, unknown] => [c.Name, keyValue(firstRowValue(rows, c.Name), c, keys.descriptor, rows[0])]);
    return key.every(([, value]) => value !== undefined) ? [Object.fromEntries(key)] : undefined;
  }

  public read(data: any): DbServerResponse {
    // An upsert without a model resolves with the rows of `SELECT SCOPE_IDENTITY()`.
    if (Array.isArray(data)) {
      const id = data.length !== 0 ? data[data.length - 1]?.ID : undefined;
      return { RowsAffected: data.length, LastInsertId: typeof id === 'number' ? id : 0, Returning: [] };
    }

    const response: { RowsAffected?: number; LastInsertId?: unknown; Returning?: unknown } | null | undefined = data;
    return {
      RowsAffected: response?.RowsAffected ?? 0,
      LastInsertId: typeof response?.LastInsertId === 'number' ? response.LastInsertId : 0,
      Returning: Array.isArray(response?.Returning) ? response.Returning : [],
    };
  }
}

@SqlDialect(MSSQL_SQL_DIALECT)
@Injectable('orm-driver-mssql')
@NewInstance()
export class MsSqlOrmDriver extends SqlDriver {
  protected _connectionPool: mssql.ConnectionPool = null as any;
  // `_executionId` went with the per-driver query timing master centralised, and
  // `TransactionStorage` moved to the `Transactions` service so ambient-connection propagation is part of
  // the contract rather than each driver's own business.

  public readonly SupportedIsolationLevels: IsolationLevel[] = ['READ UNCOMMITTED', 'READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE'];

  // 2100 per RPC, a few of which tedious spends on sp_executesql itself.
  public readonly MaxBindings = 2000;

  public readonly MaxInsertRows = 1000;

  protected override readonly ReroutesEndedTransaction = false;

  constructor(options: IDriverOptions) {
    super(Object.assign({ AliasSeparator: '#' }, options));
  }

  public executeOnDb(stmt: string, params: any[], context: QueryContext): Promise<any> {
    return this.Transactions.withSessionSettings(() => this.runQuery(stmt, params, context));
  }

  private async runQuery(stmt: string, params: any[], context: QueryContext): Promise<any> {
    let finalQuery = stmt.replaceAll('`', '');

    // Check if we're inside a transaction context and use that request.
    // The context comes from the base driver; only this driver's `_begin` populates it, so
    // it must be narrowed from ITransactionContext to read `request`.
    const txContext = this.Transactions.Ambient as IMsSqlTransactionContext | undefined;
    const req = txContext ? txContext.transaction.request() : this.connectedPool().request();

    finalQuery = toNamedParameters(finalQuery, params?.length ?? 0);
    this.toDriverParams(params).forEach((value, index) => req.input(`p${index}`, value));

    const send = () => req.query(finalQuery);
    const sending = txContext ? (txContext.lastStatement ?? Promise.resolve()).then(send) : send();
    if (txContext) txContext.lastStatement = sending.catch(() => undefined);

    const result = await sending.catch((err: unknown) => {
      throw mapMsSqlError(err, { Host: this.Options.Host, User: this.Options.User, Name: this.Options.Name }, stmt, params);
    });

    switch (context) {
      case QueryContext.Update:
      case QueryContext.Delete:
        return {
          // the counts of an AFTER trigger's statements, nested triggers included, come before the statement's own
          RowsAffected: result.rowsAffected.at(-1),
        };
      case QueryContext.Insert:
      case QueryContext.Upsert:
        return insertResultOf(result, context);
      default:
        return result.recordset;
    }
  }

  /** The rows of one statement in tedious's stream mode, with the request paused while a batch waits. Leaving early cancels the request. */
  public async *executeStreamOnDb(stmt: string, params: unknown[], options: { batchSize: number }): AsyncGenerator<unknown> {
    const request = this.connectedPool().request();
    request.stream = true;
    this.toDriverParams(params).forEach((value, index) => request.input(`p${index}`, value));

    const queue = new RowQueue(request, options.batchSize);
    request.on('row', (row: unknown) => queue.push(row));
    request.on('error', (err: unknown) => queue.fail(mapMsSqlError(err, { Host: this.Options.Host, User: this.Options.User, Name: this.Options.Name }, stmt, params)));
    request.on('done', () => queue.end());
    // in stream mode the outcome arrives through the events above; the promise repeats it
    void request.query(toNamedParameters(stmt.replaceAll('`', ''), params?.length ?? 0)).catch(() => undefined);

    let complete = false;
    try {
      yield* queue.read();
      complete = true;
    } finally {
      if (!complete) {
        request.cancel();
        await queue.discard();
      }
    }
  }

  /** Refuses with the code `mssql` gives a pool that is not open, before `connect()` and after `disconnect()`. */
  private connectedPool(): mssql.ConnectionPool {
    if (!this._connectionPool) {
      throw new OrmException(`connection ${this.Options.Name} is not open: connect() did not run, failed, or disconnect() closed it`, undefined, undefined, undefined, new mssql.ConnectionError('Connection not yet open.', 'ENOTOPEN'));
    }

    return this._connectionPool;
  }

  public supportedFeatures(): ISupportedFeature {
    return {
      /**
       * FALSE. This driver registers `UnsupportedEventQueryCompiler` /
       * `UnsupportedDropEventQueryCompiler`, which throw `MethodNotImplemented` rather than
       * falling through to the shared ones. Scheduling on this platform is SQL Server Agent;
       * until this driver implements it, claiming support only means the failure happens later
       * and further from its cause.
       *
       * The dialect contract check is what surfaced this — it saw the shared
       * MySQL event compiler answering for a driver whose dialect is `mssql`.
       */
      events: false,
      insertReturning: false,
      concurrentTransactions: true,
      nativeJson: false,
      streaming: true,
      upsertGuard: true,
      tableIndexes: true,
      tableForeignKeys: true,
    };
  }

  public async ping(): Promise<boolean> {
    try {
      await this.executeOnDb('SELECT 1', [], QueryContext.Select);
      return true;
    } catch {
      return false;
    }
  }

  protected connectionConfig(): mssql.config {
    const options = this.Options.Options ?? {};
    const pool = this.Lifecycle.resolvedPoolOptions();

    return {
      user: this.Options.User,
      password: this.Options.Password,
      database: this.Options.Database,
      server: this.Options.Host!,
      port: this.Options.Port,
      requestTimeout: options.RequestTimeout,
      connectionTimeout: options.ConnectionTimeout,
      options: {
        trustServerCertificate: (options.TrustServerCertificate as boolean) ?? false,
        cryptoCredentialsDetails: options.CryptoCredentialsDetails ? options.CryptoCredentialsDetails : {},
        // set only when configured: an undefined key here would override mssql's own default
        ...(options.Encrypt !== undefined ? { encrypt: options.Encrypt as boolean } : {}),
        ...(options.InstanceName ? { instanceName: options.InstanceName as string } : {}),
        // tedious's default, stated so that no config override brings local-zone Date bindings back
        useUTC: true,
      },
      pool: {
        max: pool.Max,
        min: pool.Min,
        idleTimeoutMillis: pool.IdleTimeout,
        acquireTimeoutMillis: pool.AcquireTimeout,
      },
    };
  }

  /** Exactly one connection: a session-owned lock must not move to another session. */
  protected dedicatedPoolConfig(appName?: string): mssql.config {
    const config = this.connectionConfig();
    return { ...config, ...(appName ? { options: { ...config.options, appName } } : {}), pool: { ...config.pool, min: 1, max: 1 } };
  }

  /**
   * A pool of one connection of this database, outside the driver's own pool. The caller closes it.
   *
   * @param appName - its application name, `program_name` in `sys.dm_exec_sessions`
   */
  public async openDedicatedPool(appName?: string): Promise<mssql.ConnectionPool> {
    const pool = new mssql.ConnectionPool(this.dedicatedPoolConfig(appName));
    pool.on('error', (err: unknown) => {
      this.Log?.warn({ error: err, connection: this.Options.Name }, 'mssql dedicated pool error for ${connection}');
    });

    await pool.connect();
    return pool;
  }

  public async connect(): Promise<OrmDriver> {
    // A pool of its own: `mssql.connect()` hands every caller the one package-global pool.
    const pool = new mssql.ConnectionPool(this.connectionConfig());

    try {
      await pool.connect();
      await pool.request().query(`USE ${msSqlEscapeIdentifier(this.Options.Database!)}`);
    } catch (err) {
      await this.closePool(pool);
      throw err;
    }

    const previous = this._connectionPool;
    this._connectionPool = pool;
    if (previous) this.retirePool(previous);
    this.Lifecycle.setState(ConnectionState.Connected);

    return this;
  }

  /** Closes a replaced pool once nothing runs on it: `mssql` refuses the next statement of an open transaction as soon as its pool starts to close. */
  private retirePool(pool: mssql.ConnectionPool): void {
    if (!pool.connected || pool.borrowed + pool.pending === 0) {
      void this.closePool(pool);
      return;
    }

    setTimeout(() => this.retirePool(pool), 1000).unref();
  }

  private async closePool(pool: mssql.ConnectionPool): Promise<void> {
    try {
      await pool.close();
    } catch (err) {
      this.Log?.warn({ error: err, connection: this.Options.Name }, 'closing an MSSQL connection pool of ${connection} failed');
    }
  }

  public resolve() {
    super.resolve();

    this.Container.register(MsSqlTableExistsCompiler).as(TableExistsCompiler);
    this.Container.register(MsSqlSchemaExistsCompiler).as(SchemaExistsCompiler);
    this.Container.register(MsSqlTablesInCompiler).as(TablesInCompiler);
    this.Container.register(MsSqlLimitCompiler).as(LimitQueryCompiler);
    this.Container.register(MsSqlOrderByCompiler).as(OrderByQueryCompiler);
    this.Container.register(MsSqlTableQueryCompiler).as(TableQueryCompiler);
    this.Container.register(MsSqlColumnQueryCompiler).as(ColumnQueryCompiler);
    this.Container.register(MsSqlDefaultValueBuilder).as(DefaultValueBuilder);
    this.Container.register(MsSqlClockQueryCompiler).as(ClockQueryCompiler);
    this.Container.register(MsSqlInsertQueryCompiler).as(InsertQueryCompiler);
    this.Container.register(MsSqlDeleteQueryCompiler).as(DeleteQueryCompiler);
    this.Container.register(MsSqlSelectQueryCompiler).as(SelectQueryCompiler);
    this.Container.register(MsSqlServerResponseMapper).as(ServerResponseMapper);
    this.Container.register(MsSqlTableAliasCompiler).as(TableAliasCompiler);
    this.Container.register(MsSqlIndexQueryCompiler).as(IndexQueryCompiler);
    this.Container.register(IsoDatetimeValueConverter).as(DatetimeValueConverter);
    this.Container.register(MsSqlOnDuplicateQueryCompiler).as(OnDuplicateQueryCompiler);
    this.Container.register(MsSqlTableKeyOperations).as(TableKeyOperations);
    this.Container.register(MsSqlCatalogReader).as(CatalogReader);
    this.Container.register(MsSqlTransactions).as(Transactions);
    this.Container.register(MsSqlInSetStatement).as(InSetStatement);
    this.Container.register(MsSqlInStatement).as(InStatement);
    this.Container.register(MsSqlColumnMethodStatement).as(ColumnMethodStatement);
    this.Container.register(MsSqlTextWrapper).as(TextWrapper);
    this.Container.register(MsSqlDateTimeWrapper).as(DateTimeWrapper);
    this.Container.register(MsSqlDateWrapper).as(DateWrapper);
    this.Container.register(MsSqlStartsWithStatement).as(StartsWithStatement);
    this.Container.register(MsSqlWhereStatement).as(WhereStatement);
    this.Container.register(MsSqlJoinStatement).as(JoinStatement);

    // T-SQL spells database DDL its own way - no CHARACTER SET, no IF NOT EXISTS.
    this.Container.register(MsSqlCreateDatabaseQueryCompiler).as(CreateDatabaseCompiler);
    this.Container.register(MsSqlDropDatabaseQueryCompiler).as(DropDatabaseCompiler);

    this.Container.register(MsSqlCreateViewCompiler).as(CreateViewCompiler);
    this.Container.register(MsSqlLiteralQuoter).as(LiteralQuoter);

    // Brackets, not the backticks this driver used to inherit from the shared layer.
    this.Container.register(BracketIdentifierQuoter).as(IdentifierQuoter);
    this.Container.register(MsSqlSqlExpressions).as(SqlExpressions);

    this.Container.register(MsSqlAlterTableQueryCompiler).as(AlterTableQueryCompiler);
    this.Container.register(MsSqlAlterColumnQueryCompiler).as(AlterColumnQueryCompiler);

    // `TRUNCATE TABLE` is valid T-SQL, so the shared compiler is claimed explicitly.
    this.Container.register(SqlTruncateTableQueryCompiler).as(TruncateTableQueryCompiler);
    this.Container.register(MsSqlTableCloneQueryCompiler).as(TableCloneQueryCompiler);

    // No native scheduler in this engine, and nothing is simulated in its place.
    this.Container.register(UnsupportedEventQueryCompiler).as(EventQueryCompiler);
    this.Container.register(UnsupportedDropEventQueryCompiler).as(DropEventQueryCompiler);

    this.Container.register(MsSqlMigrationLock).as(MigrationLock);
    this.Container.register(MsSqlMigrationService).as(DefaultMigrationService);
  }

  public async disconnect(): Promise<OrmDriver> {
    this.Lifecycle.stopHealthCheck();
    this.Lifecycle.setState(ConnectionState.Disconnected);

    if (this._connectionPool) {
      await this._connectionPool.close();
      this._connectionPool = null as any;
    }
    return this;
  }

  /** The schema of the tables this connection reads and changes: `Options.Schema`, else dbo, never the login's default schema. */
  public tableSchemaName(): string {
    return connectionSchema(this.Options) ?? 'dbo';
  }

  private msSqlCtx(ctx: ITransactionContext): IMsSqlTransactionContext {
    return ctx as IMsSqlTransactionContext;
  }

  protected async _begin(options?: ITransactionOptions): Promise<ITransactionContext> {
    const transaction = this.connectedPool().transaction();

    await transaction.begin(options?.isolation ? MSSQL_ISOLATION_LEVELS[options.isolation] : undefined);

    const ctx: IMsSqlTransactionContext = { transaction, request: transaction.request(), depth: 0 };
    return ctx;
  }

  protected async _commit(ctx: ITransactionContext): Promise<void> {
    await this.msSqlCtx(ctx).transaction.commit();
  }

  protected async _rollback(ctx: ITransactionContext): Promise<void> {
    await this.msSqlCtx(ctx).transaction.rollback();
  }

  // savepoint names cannot be bound parameters, so they are inlined with MSSQL's own
  // bracket quoting rather than the backtick dialect the shared SQL layer uses
  protected async _savepoint(ctx: ITransactionContext, name: string): Promise<void> {
    await this.msSqlCtx(ctx).request.query(`SAVE TRANSACTION ${msSqlEscapeIdentifier(name)}`);
  }

  protected async _releaseSavepoint(_ctx: ITransactionContext, _name: string): Promise<void> {
    // MSSQL has no RELEASE SAVEPOINT: a save point simply stops being reachable once the
    // enclosing transaction commits. Nothing to do, but the contract requires the hook.
  }

  protected async _rollbackToSavepoint(ctx: ITransactionContext, name: string): Promise<void> {
    await this.msSqlCtx(ctx).request.query(`ROLLBACK TRANSACTION ${msSqlEscapeIdentifier(name)}`);
  }

  protected async _dispose(_ctx: ITransactionContext): Promise<void> {
    // no-op: `mssql` owns the pooling and reclaims the transaction's connection itself
  }
}
