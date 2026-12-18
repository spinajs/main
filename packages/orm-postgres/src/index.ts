/* eslint-disable @typescript-eslint/no-explicit-any */
import { PostgresSqlExpressions } from './expressions.js';
import { Injectable, NewInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { SessionSettingsQueryCompiler, QueryContext, OrmDriver, IColumnDescriptor, TableExistsCompiler, SchemaExistsCompiler, TablesInCompiler, ServerResponseMapper, ISupportedFeature, IsolationLevel, ITransactionContext, ITransactionOptions, ConnectionState, IPoolMetrics, IdentifierQuoter, InStatement, OnDuplicateQueryCompiler, ColumnQueryCompiler, AlterColumnQueryCompiler, AlterTableQueryCompiler, RawQuery, LimitQueryCompiler, TruncateTableQueryCompiler, DefaultValueBuilder, InsertQueryCompiler, CreateDatabaseCompiler, DropDatabaseCompiler, TableAliasCompiler, CreateViewCompiler, LiteralQuoter, EventQueryCompiler, DropEventQueryCompiler, DatetimeValueConverter, JsonValueConverter, NowExpression, JoinStatement, DateTimeWrapper, SqlExpressions, IndexQueryCompiler, LiveForeignKey, LiveIndex, groupIndexColumns, SqlDialect, MigrationLock, SchemaOperations, TransactionAborted, TableCloneQueryCompiler, CreatePolicyCompiler, DropPolicyCompiler, RowSecurityCompiler, SessionSettingStatement, RoleMembershipStatement, PolicyExistsStatement } from '@spinajs/orm';
import { POSTGRES_SQL_DIALECT } from './sql-dialect.js';
export { POSTGRES_SQL_DIALECT } from './sql-dialect.js';
import { SqlDriver, SqlTruncateTableQueryCompiler, SqlAlterTableQueryCompiler, SqlDropDatabaseQueryCompiler, UnsupportedEventQueryCompiler, UnsupportedDropEventQueryCompiler } from '@spinajs/orm-sql';
import pg from 'pg';
import Cursor from 'pg-cursor';
import { PostgresTableExistsCompiler, PostgresSchemaExistsCompiler, PostgresTablesInCompiler, PostgresLimitQueryCompiler, PostgresOnDuplicateQueryCompiler, PostgresInsertQueryCompiler, PostgresColumnQueryCompiler, PostgresAlterColumnQueryCompiler, PostgresCreateDatabaseQueryCompiler, PostgresDefaultValueBuilder, PostgresTableAliasCompiler, PostgresCreateViewCompiler, PostgresCreatePolicyCompiler, PostgresDropPolicyCompiler, PostgresRowSecurityCompiler, PostgresIndexQueryCompiler, PostgresSessionSettingsCompiler, PostgresTableCloneQueryCompiler } from './compilers.js';
import { DoubleQuoteIdentifierQuoter, pgEscapeIdentifier, PostgresInStatement, PostgresSessionSettingStatement, PostgresRoleMembershipStatement, PostgresPolicyExistsStatement, PostgresLiteralQuoter, PostgresNowExpression, PostgresJoinStatement, PostgresDateTimeWrapper, searchPathSql } from './statements.js';
import { hasSearchPathList, searchPathOf, type IPostgresDriverOptions } from './search-path.js';
import { mapPostgresError } from './errors.js';
import { ITableColumnInfo, IConstraintInfo } from './types.js';
import { PostgresDatetimeValueConverter, PostgresJsonValueConverter } from './converters.js';
import { normalizePostgresPlan } from './explain.js';
import type { IDriverOptions, QueryPlan } from '@spinajs/orm';
import { PostgresMigrationLock } from './migration-lock.js';
import { PostgresSchemaOperations } from './schema-operations.js';
import { CancellableClient, sendCancelRequest } from './cancel.js';

export * from './compilers.js';
export * from './expressions.js';
export * from './statements.js';
export * from './search-path.js';
export * from './errors.js';
export * from './converters.js';
export * from './explain.js';
export * from './migration-lock.js';
export * from './schema-operations.js';

export interface IPostgresTransactionContext extends ITransactionContext {
  connection: pg.PoolClient;
  /** A ROLLBACK or a ROLLBACK TO SAVEPOINT failed: the session may still hold the transaction, with work reported as undone. */
  rollbackFailed?: boolean;
  /** The error of the failed ROLLBACK TO SAVEPOINT, the `inner` of the commit's refusal. */
  savepointRollbackFailure?: Error;
  /** The error of a statement that got no answer from the server (pg's query_timeout): it may still run there, and a COMMIT would commit it. */
  abandoned?: unknown;
  /** The first statement failure since `BEGIN` or the last `ROLLBACK TO SAVEPOINT`. */
  failure?: Error;
}

/**
 * SQLSTATE classes that mean the transport died rather than the statement being wrong.
 * 08xxx is the connection-exception class; 57P01–57P03 are the server telling us it is
 * going away ( admin shutdown, crash shutdown, cannot connect now ).
 */
const PG_RETRYABLE_CODES = new Set(['08000', '08001', '08003', '08004', '08006', '08007', '57P01', '57P02', '57P03']);

/**
 * The server answered and the session lives on: pg's DatabaseError, or PGlite's own class (not a pg.DatabaseError at
 * run time), which carries the server's severity and SQLSTATE code. A FATAL or PANIC answer ends the session.
 * Every server answer carries a severity; pg-protocol's own "received invalid response" is a DatabaseError without one.
 */
function answeredByServer(err: unknown): boolean {
  const severity = err instanceof Error && 'severity' in err ? err.severity : undefined;
  if (typeof severity !== 'string' || severity === 'FATAL' || severity === 'PANIC') return false;
  return err instanceof pg.DatabaseError || (err instanceof Error && 'code' in err && typeof err.code === 'string');
}

/**
 * Rewrites every `?` in a statement into `$1..$n` positional parameters, unbounded — it does
 * not know how many bindings actually exist. `executeOnDb` never calls this directly; it goes
 * through `toDriverStatement`, which stops at the number of bindings instead.
 */
export function toPositionalParameters(stmt: string): string {
  let i = 0;
  return stmt.replace(/\?/g, () => `$${++i}`);
}

/**
 * A statement without bindings cannot hold a placeholder: any `?` in it is text ( an inlined
 * literal ). With bindings, only the first `params.length` `?` occurrences are rewritten — a
 * `?` past that count is text too ( an inlined literal in the untouched remainder of the
 * statement ), same bound `toNamedParameters` applies on the MSSQL driver.
 */
export function toDriverStatement(stmt: string, params?: unknown[]): string {
  const count = params?.length ?? 0;
  if (count === 0) {
    return stmt;
  }

  // Quoted literals / identifiers and the jsonb operators `?|` `?&` are text, not placeholders.
  let i = 0;
  return stmt.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|\?&|\?\|(?!\|)|\?/g, (match) => (match === '?' && i < count ? `$${++i}` : match));
}

const defaultParser = pg.types.getTypeParser as unknown as (oid: number, format?: string) => (value: string) => unknown;
const parseTimestamptz = defaultParser(pg.types.builtins.TIMESTAMPTZ, 'text');
const parseDate = defaultParser(pg.types.builtins.DATE, 'text');
const TIMESTAMP_OID: number = pg.types.builtins.TIMESTAMP;
const DATE_OID: number = pg.types.builtins.DATE;
const TIMESTAMP_ARRAY_OID = 1115;
const DATE_ARRAY_OID = 1182;
const parseTextArray = defaultParser(1009, 'text');

/**
 * Parses `timestamp` (without time zone) as UTC: the datetime converter writes UTC into such a
 * column, and pg's own parser reads it in the process zone.
 */
export function parseUtcTimestamp(value: string): unknown {
  if (value === 'infinity' || value === '-infinity') {
    return parseTimestamptz(value);
  }

  return value.endsWith(' BC') ? parseTimestamptz(`${value.slice(0, -3)}+00 BC`) : parseTimestamptz(`${value}+00`);
}

/** Parses `date` as UTC midnight of its calendar day; pg's own parser takes local midnight, which read as UTC is the day before east of UTC. */
export function parseUtcDate(value: string): unknown {
  if (value === 'infinity' || value === '-infinity') {
    return parseDate(value);
  }

  return value.endsWith(' BC') ? parseUtcTimestamp(`${value.slice(0, -3)} 00:00:00 BC`) : parseUtcTimestamp(`${value} 00:00:00`);
}

// pg-types parses the elements of a timestamp[] and a date[] with its own scalar parsers, in the process zone.
function eachElement(parse: (value: string) => unknown): (value: string) => unknown {
  const element = (v: unknown): unknown => (Array.isArray(v) ? v.map(element) : typeof v === 'string' ? parse(v) : v);
  return (value) => element(parseTextArray(value));
}

const parseUtcTimestampArray = eachElement(parseUtcTimestamp);
const parseUtcDateArray = eachElement(parseUtcDate);

/** The pool's type parsers: `timestamp` and `date` as UTC, also as array elements; the rest as pg reads them ( `timestamptz` text carries its offset ). */
export function utcTypeParser(oid: number, format?: string): (value: string) => unknown {
  if (format !== 'binary' && oid === TIMESTAMP_OID) {
    return parseUtcTimestamp;
  }

  if (format !== 'binary' && oid === DATE_OID) {
    return parseUtcDate;
  }

  if (format !== 'binary' && oid === TIMESTAMP_ARRAY_OID) {
    return parseUtcTimestampArray;
  }

  if (format !== 'binary' && oid === DATE_ARRAY_OID) {
    return parseUtcDateArray;
  }

  return defaultParser(oid, format);
}

// Per pool, not the global pg.types: that registry is shared with every other pg user in the process.
const UTC_TYPES = { getTypeParser: utcTypeParser } as unknown as pg.CustomTypesConfig;

const QUOTED_LITERAL_DEFAULT = /^'((?:[^']|'')*)'::[a-z0-9_ ."]+$/i;
const NUMERIC_LITERAL_DEFAULT = /^\(?-?\d+(\.\d+)?\)?$/;

/**
 * `column_default` is SQL text, and a new model copies `DefaultValue` into its properties.
 * Scalar literals become values of the column type (int8/numeric stay strings, as node-postgres
 * reads them); anything else is an expression only the server can evaluate, so it stays a
 * RawQuery and the insert leaves the column to the server default.
 */
export function parseColumnDefault(raw: string | null | undefined, udtName: string): unknown {
  if (raw === null || raw === undefined || /^NULL(::.+)?$/i.test(raw)) {
    return null;
  }

  const quoted = QUOTED_LITERAL_DEFAULT.exec(raw);
  const text = quoted ? quoted[1].replace(/''/g, "'") : NUMERIC_LITERAL_DEFAULT.test(raw) ? raw.replace(/[()]/g, '') : /^(true|false)$/i.test(raw) ? raw.toLowerCase() : undefined;

  return text === undefined ? RawQuery.create(raw) : typedLiteralDefault(text, udtName, raw);
}

function typedLiteralDefault(text: string, udtName: string, raw: string): unknown {
  switch (udtName) {
    case 'varchar':
    case 'bpchar':
    case 'text':
    case 'int8':
    case 'numeric':
      return text;
    case 'int2':
    case 'int4':
    case 'float4':
    case 'float8':
      return Number(text);
    case 'bool':
      return text === 'true' || text === 't';
    default:
      return RawQuery.create(raw);
  }
}

// pg_constraint.confdeltype / confupdtype
const PG_REFERENTIAL_ACTIONS: ReadonlyMap<string, string> = new Map([
  ['a', 'NO ACTION'],
  ['r', 'RESTRICT'],
  ['c', 'CASCADE'],
  ['n', 'SET NULL'],
  ['d', 'SET DEFAULT'],
]);

export class PostgresServerResponseMapper extends ServerResponseMapper {
  public read(data: any, pkNames?: string[]) {
    // Upserts resolve with their RETURNING rows directly.
    if (Array.isArray(data)) {
      const last = data.length !== 0 ? data[data.length - 1] : undefined;
      const key = pkNames && pkNames.length === 1 && last ? last[pkNames[0]] : 0;

      return {
        RowsAffected: data.length,
        // A uuid / assigned key is not a number and has no identity semantics.
        LastInsertId: typeof key === 'number' ? key : 0,
        Returning: data,
      };
    }

    // A RETURNING insert arrives normalized by executeOnDb, carrying its rows; a plain
    // run carries none. Passing the rows through is what lets the caller read generated keys.
    return {
      RowsAffected: data?.RowsAffected ?? 0,
      LastInsertId: data?.LastInsertId ?? 0,
      Returning: Array.isArray(data?.Returning) ? data.Returning : ([] as any[]),
    };
  }
}

@SqlDialect(POSTGRES_SQL_DIALECT)
@Injectable('orm-driver-postgres')
@NewInstance()
export class PostgresOrmDriver extends SqlDriver {
  protected Pool: pg.Pool;

  protected static WarnedNoCancelKey = false;

  /**
   * Postgres parses all four standard levels; READ UNCOMMITTED is accepted and behaves as
   * READ COMMITTED, which is the standard-permitted upgrade, so it is not refused here.
   */
  public readonly SupportedIsolationLevels: IsolationLevel[] = ['READ UNCOMMITTED', 'READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE'];

  /** The wire protocol counts parameters in an Int16. */
  public readonly MaxBindings = 65535;

  /**
   * pg hands NUMERIC/DECIMAL and BIGINT back as STRINGS: both can exceed 2^53, where a
   * float loses exactly the precision those types exist to keep, so node-postgres refuses
   * to guess. No converter along the way changes that, so the RESPONSE schema has to say
   * the same thing as the runtime. Reads only — on the request side these stay numbers.
   */
  public readonly ResponseSchemaTypes: Readonly<Record<string, unknown>> = {
    decimal: { type: 'string' },
    numeric: { type: 'string' },
    bigint: { type: 'string' },
    timestamptz: { type: 'string', format: 'date-time' },
  };

  public executeOnDb(stmt: string, params: any[], context: QueryContext): Promise<any> {
    // Reads and writes are both retried: `withReconnect` only re-runs on transport
    // failures, where the statement provably never reached the server.
    const bound = this.toDriverParams(params);
    return this.withSessionSettings(() => this.withReconnect(() => this._executeOnDbOnce(stmt, bound, context)));
  }

  public async explain(sql: string, bindings: unknown[], rawSql = true): Promise<QueryPlan> {
    return normalizePostgresPlan(await this.runExplain('EXPLAIN (FORMAT JSON)', sql, bindings, rawSql));
  }

  protected isRetryableError(err: unknown): boolean {
    // Inside a transaction the connection carried uncommitted state. Reconnecting and
    // replaying one statement would silently apply it OUTSIDE the transaction.
    if (this.CurrentTransaction) {
      return false;
    }

    if (super.isRetryableError(err)) {
      return true;
    }

    let current: any = err;
    let depth = 0;
    while (current && depth < 5) {
      if (typeof current.code === 'string' && PG_RETRYABLE_CODES.has(current.code)) {
        return true;
      }
      current = current.inner ?? current.cause;
      depth++;
    }

    return false;
  }

  private async queryInTransaction(tx: IPostgresTransactionContext, sql: string, params: unknown[]): Promise<pg.QueryResult> {
    try {
      return await tx.connection.query(sql, params);
    } catch (err) {
      if (!answeredByServer(err)) tx.abandoned ??= err;
      throw err;
    }
  }

  private async queryOnPooledClient(sql: string, params: unknown[]): Promise<pg.QueryResult> {
    const client = await this.acquireClient();
    let abandoned = false;

    try {
      return await client.query(sql, params);
    } catch (err) {
      // Without the server's answer (pg's query_timeout) the statement may still run on this session: pooled, the next caller would queue behind it.
      abandoned = !(err instanceof pg.DatabaseError);
      if (abandoned) {
        void this.cancelAbandoned(client);
      }
      throw err;
    } finally {
      client.release(abandoned);
    }
  }

  protected async _executeOnDbOnce(stmt: string, params: any[], context: QueryContext): Promise<any> {
    const finalQuery = toDriverStatement(stmt, params);

    // The context comes from the base driver; only this driver's `_begin` ever populates
    // it, and it always puts a PoolClient in. An ended transaction's context is none.
    const txContext = this.CurrentTransaction as IPostgresTransactionContext | undefined;

    try {
      let result: pg.QueryResult;

      if (txContext?.connection) {
        // A transaction owns its client for its whole lifetime — statements must never
        // land on another pooled connection.
        result = await this.queryInTransaction(txContext, finalQuery, params);
      } else {
        result = await this.queryOnPooledClient(finalQuery, params);
      }

      switch (context) {
        case QueryContext.Update:
        case QueryContext.Delete:
          return {
            RowsAffected: result.rowCount ?? 0,
          };
        case QueryContext.Insert:
        case QueryContext.Upsert:
        case QueryContext.InsertReturning:
          // Postgres has no LAST_INSERT_ID counter at all — generated keys travel in the
          // RETURNING rows, which insertReturning: true makes the ORM ask for.
          return {
            RowsAffected: result.rowCount ?? result.rows.length,
            LastInsertId: 0,
            Returning: result.rows ?? [],
          };
        default:
          return result.rows;
      }
    } catch (err) {
      const mapped = mapPostgresError(
        err,
        {
          Host: this.Options.Host,
          User: this.Options.User,
          Name: this.Options.Name,
        },
        stmt,
        params,
      );
      if (txContext) txContext.failure ??= mapped;
      throw mapped;
    }
  }

  public async *executeStreamOnDb(stmt: string, params: unknown[], options: { batchSize: number }): AsyncGenerator<unknown> {
    const bound = this.toDriverParams(params);
    const mapError = (err: unknown) => mapPostgresError(err, { Host: this.Options.Host, User: this.Options.User, Name: this.Options.Name }, stmt, params);
    // pg hands its own parsers to a cursor that has none, but only through an internal; the pool's parsers read timestamp as UTC
    const cursor = new Cursor<unknown>(toDriverStatement(stmt, bound), bound, { types: UTC_TYPES });
    const client = await this.withReconnect(async () => {
      try {
        return await this.acquireClient();
      } catch (err) {
        throw mapError(err);
      }
    });

    // a cursor closed on a dead connection waits for a readyForQuery that never comes
    let connectionLost = false;
    let onEnd: () => void = () => undefined;
    const lost = new Promise<void>((resolve) => {
      onEnd = () => {
        connectionLost = true;
        resolve();
      };
    });
    client.once('end', onEnd);
    let failed = false;

    try {
      client.query(cursor);
      for (;;) {
        const rows = await cursor.read(options.batchSize);
        if (rows.length === 0) {
          return;
        }
        yield* rows;
      }
    } catch (err) {
      failed = true;
      if (!(err instanceof pg.DatabaseError)) {
        void this.cancelAbandoned(client);
      }
      throw mapError(err);
    } finally {
      try {
        if (!failed && !connectionLost) {
          await Promise.race([cursor.close(), lost]);
        }
      } finally {
        client.removeListener('end', onEnd);
        // pg destroys a client released with `true` instead of pooling a connection left mid-protocol
        client.release(failed || connectionLost);
      }
    }
  }

  /**
   * Asks the server to stop the statement of a client that is destroyed without the server's answer, so its backend
   * does not run on beside the pool's replacement. Never rejects; resolves once the request is sent or has failed.
   *
   * @returns undefined when there is nothing to cancel: the socket is closed, the client has no key, or the option is off
   */
  protected cancelAbandoned(client: pg.PoolClient): Promise<void> | undefined {
    const enabled = (this.Options.Options as Record<string, unknown> | undefined)?.CancelAbandonedStatements !== false;
    if (!enabled || !(client instanceof CancellableClient)) {
      return undefined;
    }

    const key = client.cancelKey;
    if (!key) {
      if (client.cancelKeyMissing && !PostgresOrmDriver.WarnedNoCancelKey) {
        // once per process: after a pg upgrade or behind a pooler every abandoned statement would repeat it
        PostgresOrmDriver.WarnedNoCancelKey = true;
        this.Log?.warn({ connection: this.Options.Name, reason: client.cancelKeyMissing }, 'abandoned statements on ${connection} will not be cancelled on the server: ${reason}');
      }
      return undefined;
    }

    return sendCancelRequest(client.host, client.port, key, this.resolvedPoolOptions().AcquireTimeout).then((err) => {
      if (err) {
        this.Log?.debug({ error: err, connection: this.Options.Name }, 'could not cancel an abandoned statement on ${connection}');
      }
      return undefined;
    });
  }

  /** Taking the client explicitly, instead of letting `Pool.query` do it out of sight, is what makes `orm_pool_acquire_seconds` a real number. */
  private async acquireClient(): Promise<pg.PoolClient> {
    if (!this.Pool) {
      // A failed reconnect leaves no pool; 08003 ( connection does not exist ) lets withReconnect retry.
      throw Object.assign(new Error('postgres pool is not connected'), { code: '08003' });
    }

    const acquireStart = process.hrtime.bigint();
    const client = await this.Pool.connect();
    this.observeAcquireSeconds(Number(process.hrtime.bigint() - acquireStart) / 1e9);
    return client;
  }

  public supportedFeatures(): ISupportedFeature {
    return {
      // No CREATE EVENT and no shared trigger dialect: scheduling on postgres is
      // pg_cron / external, and claiming support would only move the failure further
      // from its cause.
      events: false,
      insertReturning: true,
      concurrentTransactions: true,
      nativeJson: true,
      // pg-cursor submits to a real pg client; PGlite's pool adapter is not one, and PgliteOrmDriver brings its own cursor
      streaming: this.Pool instanceof pg.Pool,
      sessionSettings: true,
    };
  }

  public resolve() {
    super.resolve();

    this.Container.register(PostgresTableExistsCompiler).as(TableExistsCompiler);
    this.Container.register(PostgresSchemaExistsCompiler).as(SchemaExistsCompiler);
    this.Container.register(PostgresTablesInCompiler).as(TablesInCompiler);
    this.Container.register(PostgresServerResponseMapper).as(ServerResponseMapper);

    /**
     * The postgres dialect. Every class that would otherwise arrive from the shared
     * `orm-sql` layer speaking MySQL is either replaced with the postgres spelling or —
     * when the shared SQL happens to be valid postgres — claimed explicitly, so nothing
     * dialect-specific is inherited by accident.
     */
    this.Container.register(DoubleQuoteIdentifierQuoter).as(IdentifierQuoter);
    this.Container.register(PostgresInStatement).as(InStatement);
    this.Container.register(PostgresSessionSettingStatement).as(SessionSettingStatement);
    this.Container.register(PostgresRoleMembershipStatement).as(RoleMembershipStatement);
    this.Container.register(PostgresPolicyExistsStatement).as(PolicyExistsStatement);
    this.Container.register(PostgresSqlExpressions).as(SqlExpressions);
    this.Container.register(PostgresIndexQueryCompiler).as(IndexQueryCompiler);
    this.Container.register(PostgresOnDuplicateQueryCompiler).as(OnDuplicateQueryCompiler);
    this.Container.register(PostgresInsertQueryCompiler).as(InsertQueryCompiler);
    this.Container.register(PostgresColumnQueryCompiler).as(ColumnQueryCompiler);
    this.Container.register(PostgresAlterColumnQueryCompiler).as(AlterColumnQueryCompiler);
    this.Container.register(PostgresLimitQueryCompiler).as(LimitQueryCompiler);
    this.Container.register(PostgresCreateDatabaseQueryCompiler).as(CreateDatabaseCompiler);
    this.Container.register(PostgresDefaultValueBuilder).as(DefaultValueBuilder);
    // Table references carry no database prefix in postgres — see PostgresTableAliasCompiler.
    this.Container.register(PostgresTableAliasCompiler).as(TableAliasCompiler);
    this.Container.register(PostgresCreateViewCompiler).as(CreateViewCompiler);
    this.Container.register(PostgresCreatePolicyCompiler).as(CreatePolicyCompiler);
    this.Container.register(PostgresDropPolicyCompiler).as(DropPolicyCompiler);
    this.Container.register(PostgresRowSecurityCompiler).as(RowSecurityCompiler);
    this.Container.register(PostgresSessionSettingsCompiler).as(SessionSettingsQueryCompiler);
    this.Container.register(PostgresLiteralQuoter).as(LiteralQuoter);
    this.Container.register(PostgresDatetimeValueConverter).as(DatetimeValueConverter);
    this.Container.register(PostgresJsonValueConverter).as(JsonValueConverter);
    this.Container.register(PostgresNowExpression).as(NowExpression);
    this.Container.register(PostgresJoinStatement).as(JoinStatement);
    this.Container.register(PostgresDateTimeWrapper).as(DateTimeWrapper);

    // Shared implementations that happen to be valid postgres, claimed explicitly.
    // DROP DATABASE IF EXISTS is among them: with this driver's quoter injected the
    // shared compiler already emits exactly the postgres statement.
    this.Container.register(SqlDropDatabaseQueryCompiler).as(DropDatabaseCompiler);
    this.Container.register(SqlTruncateTableQueryCompiler).as(TruncateTableQueryCompiler);
    this.Container.register(SqlAlterTableQueryCompiler).as(AlterTableQueryCompiler);
    this.Container.register(PostgresTableCloneQueryCompiler).as(TableCloneQueryCompiler);

    // No native scheduler in this engine, and nothing is simulated in its place.
    this.Container.register(UnsupportedEventQueryCompiler).as(EventQueryCompiler);
    this.Container.register(UnsupportedDropEventQueryCompiler).as(DropEventQueryCompiler);

    this.Container.register(PostgresMigrationLock).as(MigrationLock);
    this.Container.register(PostgresSchemaOperations).as(SchemaOperations);
  }

  /** pg.Pool publishes its bookkeeping — no private-field spelunking needed here. */
  public poolMetrics(): IPoolMetrics {
    return {
      Size: this.Pool?.totalCount ?? 0,
      InUse: Math.max((this.Pool?.totalCount ?? 0) - (this.Pool?.idleCount ?? 0), 0),
      Waiting: this.Pool?.waitingCount ?? 0,
    };
  }

  public async ping(): Promise<boolean> {
    try {
      // deliberately bypasses `withReconnect` — a health probe that reconnects on its own
      // would turn one dead connection into a reconnect storm on every tick.
      await this._executeOnDbOnce('SELECT 1', [], QueryContext.Select);
      return true;
    } catch {
      return false;
    }
  }

  protected poolConfig(): pg.PoolConfig {
    const pool = this.resolvedPoolOptions();

    return {
      host: this.Options.Host,
      user: this.Options.User,
      password: this.Options.Password,
      port: this.Options.Port,
      database: this.Options.Database,
      max: pool.Max,
      min: pool.Min,
      idleTimeoutMillis: pool.IdleTimeout,
      connectionTimeoutMillis: pool.AcquireTimeout,
      // now(), date_trunc() and the text of a timestamptz follow the session zone. pg reads PGOPTIONS only
      // when no options are given, so it is kept here.
      options: `${process.env.PGOPTIONS ?? ''} -c TimeZone=UTC`.trim(),
      types: UTC_TYPES,
      Client: CancellableClient,
    };
  }

  public async connect(): Promise<OrmDriver> {
    // A reconnect replaces the pool; the dead one still holds its sockets and timers.
    const previous = this.Pool;
    this.Pool = null as any;
    await previous?.end().catch(() => undefined);

    this.Pool = new pg.Pool(this.poolConfig());

    // An idle client's connection can die between checkouts; without a listener pg emits
    // 'error' on the pool and an unhandled 'error' event kills the process.
    this.Pool.on('error', (err) => {
      this.Log?.warn({ error: err, connection: this.Options.Name }, 'postgres pool connection error for ${connection}');
    });

    // search_path is a session setting, so it is set on each connection as the pool opens it; the
    // listener is in place before the probe below, so no connection misses it.
    const path = searchPathOf(this.Options);
    const listed = hasSearchPathList(this.Options);
    this.Pool.on('connect', (c) => {
      // The pool listens for errors only while a client is idle. A checked-out client whose
      // socket dies emits 'error' too, and unhandled that kills the process; the statement in
      // flight already rejects with the same error.
      c.on('error', () => undefined);

      if (path) {
        const schema = path.join(', ');
        c.query(`SET search_path TO ${searchPathSql(path)}`).catch((err: Error) => {
          this.Log?.warn({ error: err, schema, connection: this.Options.Name }, 'could not set search_path to ${schema} for ${connection}');
          // on the server's default path a statement would read other schemas than the list names: the client is ended, not used
          if (listed && c instanceof pg.Client) {
            c.end().catch(() => undefined);
          }
        });
      }
    });

    try {
      const client = await this.Pool.connect();
      client.release();

      this.setState(ConnectionState.Connected);
      return this;
    } catch (err) {
      await this.Pool.end().catch(() => undefined);
      this.Pool = null as any;
      throw err;
    }
  }

  /**
   * A client of this connection outside the pool, so a pool reconnect leaves it alone. The caller ends it.
   *
   * @param applicationName - its `application_name`, shown in `pg_stat_activity`
   */
  public async openDedicatedClient(applicationName?: string): Promise<pg.Client> {
    const client = new pg.Client({ ...this.poolConfig(), ...(applicationName ? { application_name: applicationName } : {}) });
    // unhandled, an 'error' from an idle client's dying socket kills the process; its holder learns of it on the next query
    client.on('error', (err) => {
      this.Log?.warn({ error: err, connection: this.Options.Name }, 'postgres dedicated client error for ${connection}');
    });

    await client.connect();

    const path = searchPathOf(this.Options);
    if (path) {
      try {
        await client.query(`SET search_path TO ${searchPathSql(path)}`);
      } catch (err) {
        await client.end().catch(() => undefined);
        throw err;
      }
    }

    return client;
  }

  public async disconnect(): Promise<OrmDriver> {
    this.stopHealthCheck();
    this.setState(ConnectionState.Disconnected);

    if (this.Pool) {
      await this.Pool.end();
      this.Pool = null as any;
    }

    return this;
  }

  public async lockTableShared(table: string): Promise<void> {
    this.assertInTransaction('lockTableShared');
    await this.schema().raw(`LOCK TABLE ${this.Container.resolve(IdentifierQuoter).quoteQualified(table)} IN SHARE MODE`);
  }

  public schemas(): string[] {
    return searchPathOf(this.Options) ?? ['public'];
  }

  public optionsForSchemas(schemas: readonly string[], options: IDriverOptions = this.Options): IDriverOptions {
    // an empty search path is read as unset: the connection would open on the server's default
    if (schemas.length === 0 || schemas.includes('')) {
      throw new InvalidArgument(`postgres: optionsForSchemas() on connection ${String(options.Name)} needs at least one schema and no empty name`);
    }

    const extra: unknown = options.Options;
    const path: IPostgresDriverOptions = { Schema: [...schemas] };
    return { ...options, Options: { ...(extra !== null && typeof extra === 'object' ? extra : {}), ...path } };
  }

  public async tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    const dbSchema = await this.tableSchema(name, schema);

    // ORDER BY ordinal_position is not decoration: column order is part of what a table
    // descriptor means, and without it postgres is free to return rows in any order.
    const tblInfo = (await this.executeOnDb(
      `SELECT column_name, data_type, udt_name, is_nullable, column_default, is_identity, character_maximum_length
       FROM information_schema.columns
       WHERE table_name = ? AND table_schema = ?
       ORDER BY ordinal_position`,
      [name, dbSchema],
      QueryContext.Select,
    )) as ITableColumnInfo[];

    if (!tblInfo || !Array.isArray(tblInfo) || tblInfo.length === 0) {
      return null as any;
    }

    const constraints = (await this.executeOnDb(
      `SELECT tc.constraint_name, kcu.column_name, tc.constraint_type
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema AND kcu.table_name = tc.table_name
       WHERE tc.table_name = ? AND tc.table_schema = ?`,
      [name, dbSchema],
      QueryContext.Select,
    )) as IConstraintInfo[];

    // The unique indexes ON CONFLICT can infer, a UNIQUE constraint's included: valid, not deferrable, no predicate, no
    // expression. Only the key columns: INCLUDE columns follow them in indkey and are not part of the target.
    // indnullsnotdistinct is PostgreSQL 15+; read through to_jsonb, an older server has no such key and the query still runs.
    const targets = (await this.executeOnDb(
      `SELECT i.relname AS index_name, a.attname AS column_name, (to_jsonb(ix) ->> 'indnullsnotdistinct')::boolean IS TRUE AS nulls_not_distinct
       FROM pg_index ix
       JOIN pg_class t ON t.oid = ix.indrelid
       JOIN pg_namespace ns ON ns.oid = t.relnamespace
       JOIN pg_class i ON i.oid = ix.indexrelid
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY ((ix.indkey::int2[])[0:ix.indnkeyatts - 1])
       WHERE ix.indisunique AND NOT ix.indisprimary AND ix.indisvalid AND ix.indimmediate AND ix.indpred IS NULL AND ix.indexprs IS NULL
         AND t.relname = ? AND ns.nspname = ?`,
      [name, dbSchema],
      QueryContext.Select,
    )) as Array<{ index_name: string; column_name: string; nulls_not_distinct: boolean }>;

    return tblInfo.map((r: ITableColumnInfo) => {
      const isPrimary = constraints.find((c) => c.constraint_type === 'PRIMARY KEY' && c.column_name === r.column_name) !== undefined;
      const isUnique = constraints.some((c) => c.constraint_type === 'UNIQUE' && c.column_name === r.column_name);
      const uniqueConstraints = targets.filter((t) => t.column_name === r.column_name).map((t) => t.index_name);
      const nullsNotDistinct = targets.filter((t) => t.column_name === r.column_name && t.nulls_not_distinct).map((t) => t.index_name);

      return {
        // udt_name is the concrete type ( int4, varchar, numeric ); data_type spells the
        // standard name ( "character varying" ) that nothing downstream recognises.
        Type: r.udt_name,
        // null for every type but bounded character types; -1 is what the other drivers report for "no length"
        MaxLength: r.character_maximum_length ?? -1,
        Comment: '',
        DefaultValue: parseColumnDefault(r.column_default, r.udt_name),
        NativeType: r.udt_name,
        Unsigned: false,
        Nullable: r.is_nullable === 'YES',
        PrimaryKey: isPrimary,
        Uuid: false,
        Ignore: false,
        IsForeignKey: false,
        Virtual: false,
        ForeignKeyDescription: null as any,
        // identity is postgres 10+; nextval() in the default is the legacy SERIAL spelling
        AutoIncrement: r.is_identity === 'YES' || (r.column_default ?? '').startsWith('nextval('),
        Name: r.column_name,
        Aggregate: false,
        Converter: null as any,
        Schema: dbSchema,
        // A primary key IS a unique constraint.
        Unique: isUnique || isPrimary,
        ...(isUnique || uniqueConstraints.length > 0 ? { UniqueConstraints: uniqueConstraints } : {}),
        ...(nullsNotDistinct.length > 0 ? { NullsNotDistinct: nullsNotDistinct } : {}),
      };
    });
  }

  /**
   * The schema a table lookup reads. Callers written against mysql semantics ( orm's model bootstrap among them ) pass
   * `Options.Database` as the schema, where database and schema are the same word. In postgres they are not: this
   * connection IS the database, so our own database name means "the default scope", not a schema called so. Without
   * this every model descriptor came back empty and inserts failed with "invalid column count".
   */
  protected schemaOf(schema?: string): string {
    const requested = schema && schema !== this.Options.Database ? schema : undefined;
    return requested ?? searchPathOf(this.Options)?.[0] ?? 'public';
  }

  /**
   * The schema an unqualified `name` resolves to here. With a list as search path that is the first schema of the
   * path that has the table; the session resolves it, so the answer is the one a statement gets.
   */
  protected async tableSchema(name: string, schema?: string): Promise<string> {
    const fixed = this.schemaOf(schema);
    if (!hasSearchPathList(this.Options) || (schema !== undefined && schema !== '' && schema !== this.Options.Database)) {
      return fixed;
    }

    const rows = (await this.executeOnDb('SELECT n.nspname AS schema FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = to_regclass(quote_ident(?))', [name], QueryContext.Select)) as Array<{ schema: string }>;
    return rows[0]?.schema ?? fixed;
  }

  public async tableIndexes(name: string, schema?: string): Promise<LiveIndex[]> {
    const dbSchema = await this.tableSchema(name, schema);
    // An expression column of an index has attnum 0 and no pg_attribute row: it comes back with a null column.
    const rows = (await this.executeOnDb(
      `SELECT i.relname AS name, a.attname AS col, ix.indisunique AS is_unique, ix.indisprimary AS is_primary,
         (to_jsonb(ix) ->> 'indnullsnotdistinct')::boolean IS TRUE AS nulls_not_distinct
       FROM pg_index ix
       JOIN pg_class t ON t.oid = ix.indrelid
       JOIN pg_namespace ns ON ns.oid = t.relnamespace
       JOIN pg_class i ON i.oid = ix.indexrelid
       CROSS JOIN LATERAL unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
       LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum AND k.attnum > 0
       WHERE t.relname = ? AND ns.nspname = ?
       ORDER BY i.relname, k.ord`,
      [name, dbSchema],
      QueryContext.Select,
    )) as Array<{ name: string; col: string | null; is_unique: boolean; is_primary: boolean; nulls_not_distinct: boolean }>;

    return groupIndexColumns(rows.map((r) => ({ name: r.name, column: r.col, unique: r.is_unique, primary: r.is_primary, nullsNotDistinct: r.nulls_not_distinct })));
  }

  public async tableForeignKeys(name: string, schema?: string): Promise<LiveForeignKey[]> {
    const dbSchema = await this.tableSchema(name, schema);
    // pg_constraint pairs the columns of a composite key by position; information_schema cannot.
    const rows = (await this.executeOnDb(
      `SELECT c.conname AS name, a.attname AS col, rt.relname AS ref_table, ra.attname AS ref_col, c.confdeltype AS on_delete, c.confupdtype AS on_update
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace ns ON ns.oid = t.relnamespace
       JOIN pg_class rt ON rt.oid = c.confrelid
       CROSS JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY AS k(attnum, refnum, ord)
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
       JOIN pg_attribute ra ON ra.attrelid = c.confrelid AND ra.attnum = k.refnum
       WHERE c.contype = 'f' AND t.relname = ? AND ns.nspname = ?
       ORDER BY c.conname, k.ord`,
      [name, dbSchema],
      QueryContext.Select,
    )) as Array<{ name: string; col: string; ref_table: string; ref_col: string; on_delete: string; on_update: string }>;

    return rows.map((r) => ({ name: r.name, column: r.col, table: r.ref_table, references: r.ref_col, onDelete: PG_REFERENTIAL_ACTIONS.get(r.on_delete), onUpdate: PG_REFERENTIAL_ACTIONS.get(r.on_update) }));
  }

  /**
   * Pulls the pooled client out of a transaction context. The base class only ever hands
   * us contexts this driver's own `_begin` produced.
   */
  private txConnection(ctx: ITransactionContext): pg.PoolClient {
    return (ctx as IPostgresTransactionContext).connection;
  }

  protected async _begin(options?: ITransactionOptions): Promise<ITransactionContext> {
    const connection = await this.Pool.connect();

    try {
      await connection.query('BEGIN');

      if (options?.isolation) {
        // Unlike MySQL, postgres sets the level INSIDE the transaction. The level is a
        // fixed, validated enum — never caller-supplied free text.
        await connection.query(`SET TRANSACTION ISOLATION LEVEL ${options.isolation}`);
      }

      return { connection, depth: 0 };
    } catch (err) {
      // Past BEGIN the session may hold an open or aborted transaction: such a client must not return to the pool.
      connection.release(true);
      throw err;
    }
  }

  protected async _commit(ctx: ITransactionContext): Promise<void> {
    const tx = ctx as IPostgresTransactionContext;
    // A nested transaction rejected as undone, but its ROLLBACK TO may never have reached the server: a COMMIT would write its work.
    if (tx.rollbackFailed === true) {
      const failure = tx.savepointRollbackFailure;
      throw new TransactionAborted(`transaction on connection ${this.Options.Name} was not committed: the ROLLBACK TO SAVEPOINT of a nested transaction failed (it may never have reached the server), so work the nested call reported as undone may still be in it; nothing of it was written; the failure: ${failure?.message ?? 'unknown'}; retry the whole transaction`, failure);
    }
    // The statement may still run on the server, and a COMMIT queued behind it would commit it.
    if (tx.abandoned !== undefined) {
      throw new TransactionAborted(`transaction on connection ${this.Options.Name} was not committed: one of its statements got no answer from the server and may still be running there, so the transaction is rolled back instead; retry the whole transaction`, tx.abandoned);
    }
    const result = await tx.connection.query('COMMIT');
    // A COMMIT of an aborted transaction raises no error: PostgreSQL rolls it back and answers with this tag.
    if (result.command === 'ROLLBACK') {
      throw new TransactionAborted(`transaction on connection ${this.Options.Name} was aborted by an earlier failed statement whose error was caught; PostgreSQL rolled it back when it was asked to commit, and nothing of it was written; the first failure: ${tx.failure?.message ?? 'unknown'}; retry the whole transaction`, tx.failure);
    }
  }

  protected async _rollback(ctx: ITransactionContext): Promise<void> {
    const tx = ctx as IPostgresTransactionContext;
    try {
      await tx.connection.query('ROLLBACK');
    } catch (err) {
      tx.rollbackFailed = true;
      throw err;
    }
  }

  // savepoint names cannot be bound parameters, so they are inlined through this driver's
  // own identifier escaper rather than passed as `?`
  protected async _savepoint(ctx: ITransactionContext, name: string): Promise<void> {
    await this.txConnection(ctx).query(`SAVEPOINT ${pgEscapeIdentifier(name)}`);
  }

  protected async _releaseSavepoint(ctx: ITransactionContext, name: string): Promise<void> {
    await this.txConnection(ctx).query(`RELEASE SAVEPOINT ${pgEscapeIdentifier(name)}`);
  }

  protected async _rollbackToSavepoint(ctx: ITransactionContext, name: string): Promise<void> {
    const tx = ctx as IPostgresTransactionContext;
    try {
      await tx.connection.query(`ROLLBACK TO SAVEPOINT ${pgEscapeIdentifier(name)}`);
    } catch (err) {
      // Never cleared, not even by a later successful ROLLBACK TO: this savepoint's work may still be in the transaction.
      tx.rollbackFailed = true;
      tx.savepointRollbackFailure ??= err instanceof Error ? err : new Error(String(err));
      throw err;
    }
    // A savepoint can only be taken in a healthy transaction, so rolling back to it heals the transaction.
    tx.failure = undefined;
  }

  protected _dispose(ctx: ITransactionContext): Promise<void> {
    const tx = ctx as IPostgresTransactionContext;
    tx.connection.release(tx.rollbackFailed === true || tx.abandoned !== undefined);
    return Promise.resolve();
  }
}
