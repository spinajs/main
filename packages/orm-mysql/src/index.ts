/* eslint-disable promise/no-promise-in-callback */
import { MySqlSessionSqlExpressions, MySqlSqlExpressions } from './expressions.js';
import { Injectable, NewInstance } from '@spinajs/di';
// No LogLevel import: master moved per-query timing out of every driver and into a single
// `Perf.measure('orm.query', ...)` around SqlDriver.execute, so duplicating it here would
// emit the same query twice. QueryBuilder / TransactionCallback / ITransaction are gone with
// the old `{ commit, rollback }` transaction shape this branch replaced. ConnectionState /
// IPoolMetrics are orm-infra's connection-resilience + pool-telemetry work.
import { QueryContext, OrmDriver, IColumnDescriptor, TableExistsCompiler, SchemaExistsCompiler, TablesInCompiler, OrmException, ServerResponseMapper, ISupportedFeature, IsolationLevel, ITransactionContext, ITransactionOptions, ConnectionState, IPoolMetrics, InSetStatement, IdentifierQuoter, OnDuplicateQueryCompiler, ColumnQueryCompiler, SelectQueryCompiler, AlterColumnQueryCompiler, AlterTableQueryCompiler, TableCloneQueryCompiler, LimitQueryCompiler, TruncateTableQueryCompiler, DefaultValueBuilder, DropEventQueryCompiler, EventQueryCompiler, CreateViewCompiler, LiteralQuoter, InsertQueryCompiler, NowExpression, TextWrapper, SqlExpressions, LiveForeignKey, LiveIndex, groupIndexColumns, referentialRule, SqlDialect, MigrationLock, TableKeyOperations, DatetimeValueConverter, TransactionAborted } from '@spinajs/orm';
import { MYSQL_SQL_DIALECT } from './sql-dialect.js';
import { BacktickIdentifierQuoter, SqlAlterColumnQueryCompiler, SqlAlterTableQueryCompiler, SqlDefaultValueBuilder, SqlDropEventQueryCompiler, SqlEventQueryCompiler, SqlLimitQueryCompiler, SqlOnDuplicateQueryCompiler, SqlTableCloneQueryCompiler, SqlTruncateTableQueryCompiler, escapeIdentifier, SqlDriver, RowQueue } from '@spinajs/orm-sql';
import * as mysql from 'mysql2';
import { ConnectionOptions, OkPacket, PoolConnection, PoolOptions } from 'mysql2';
import type { Connection as PromiseConnection } from 'mysql2/promise';
import { MySqlMigrationLock } from './migration-lock.js';
import { MySqlTableKeyOperations } from './table-key-operations.js';
import { MySqlColumnQueryCompiler, MySqlCreateViewCompiler, MySqlInsertQueryCompiler, MySqlSelectQueryCompiler, MySqlTableExistsCompiler, MySqlSchemaExistsCompiler, MySqlTablesInCompiler } from './compilers.js';
import { MySqlInSetStatement, MySqlLiteralQuoter, MySqlNowExpression, MySqlSessionNowExpression, MySqlTextWrapper } from './statements.js';
import { MySqlDatetimeValueConverter } from './converters.js';
import { IMySqlSessionZone, mySqlSessionZone } from './time-zone.js';
import { mapMySqlError } from './errors.js';
import { normalizeMysqlPlan } from './explain.js';
import type { InsertQueryBuilder, QueryPlan } from '@spinajs/orm';
import { mysqlInsertedKeys, reportedAutoIncrementStep, TRACK_AUTO_INCREMENT_STEP } from './inserted-keys.js';

export * from './errors.js';
import { IIndexInfo, ITableColumnInfo, ITableTypeInfo } from './types.js';
import { Client as SSHClient } from 'ssh2';
import fs from 'fs';
import { Duplex, PassThrough } from 'stream';

export * from './compilers.js';
export * from './statements.js';
export * from './converters.js';
export * from './time-zone.js';

export * from './expressions.js';
export * from './explain.js';
export * from './migration-lock.js';
export * from './table-key-operations.js';

export interface IMySqlTransactionContext extends ITransactionContext {
  connection: PoolConnection;

  /** The error after which InnoDB rolled the whole transaction back; every later statement, savepoint and commit of it is refused. */
  rolledBackBy?: unknown;

  /** COMMIT or ROLLBACK answered OK: the session holds no open transaction, so autocommit can be restored. */
  ended?: boolean;
}

/**
 * Numeric column types whose DEFAULT is a plain literal, so it can be read back as a number.
 *
 * DECIMAL and NUMERIC are deliberately absent: mysql2 hands their VALUES back as strings
 * ( `decimalNumbers` off - above 2^53 a float loses exactly the precision DECIMAL exists to keep ),
 * so parsing only their DEFAULT would make an unset column a number while every column read from a
 * row stays text - a rarer and worse inconsistency than the one this fixes.
 */
const MYSQL_NUMERIC_DEFAULT_TYPES = new Set(['tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint', 'float', 'double']);

// A non-utf8mb4 database keeps the session as it is: a latin1 collation_connection would make the literals latin1.
const SET_SESSION_COLLATION = "SET collation_connection = IF(@@character_set_database = 'utf8mb4', @@collation_database, @@collation_connection)";

// InnoDB rolls the whole transaction back on a deadlock and on a full lock table (ha_innodb.cc marks both for rollback);
// on a lock wait timeout only under innodb_rollback_on_timeout. Every other error undoes the failed statement only.
const ER_LOCK_DEADLOCK = 1213;
const ER_LOCK_TABLE_FULL = 1206;
const ER_LOCK_WAIT_TIMEOUT = 1205;

function errnoOf(err: unknown): unknown {
  return typeof err === 'object' && err !== null && 'errno' in err ? err.errno : undefined;
}

/**
 * A column's DEFAULT, as the type of the column it belongs to.
 *
 * `INFORMATION_SCHEMA.COLUMNS.COLUMN_DEFAULT` is itself a TEXT column, so MySQL reports the default
 * of `kickback FLOAT NOT NULL DEFAULT 0` as the string `'0'`, exactly like it reports the default of
 * a VARCHAR. `ModelBase.setDefaults()` copies that value straight onto a new model, and nothing
 * downstream re-types it: a column with a value converter is rescued on the way out ( `@Bool()` ),
 * one without is not. A freshly constructed model therefore answered `kickback: "0"` where its own
 * published schema - built from the column TYPE, which is right - says `number`, and a generated
 * client rejected the 201 whose row had been written perfectly well.
 *
 * Only literal defaults are converted. MySQL also reports EXPRESSIONS here ( `CURRENT_TIMESTAMP`,
 * `uuid()`, and in 8.0 any parenthesised expression ), which are not values in any type and are
 * passed through untouched, as before.
 */
export function parseColumnDefault(raw: string | null | undefined, dataType: string): any {
  if (raw === null || raw === undefined) {
    return raw;
  }

  if (!MYSQL_NUMERIC_DEFAULT_TYPES.has(dataType?.toLowerCase())) {
    return raw;
  }

  // `Number('')` is 0 and `Number('CURRENT_TIMESTAMP')` is NaN - neither is a default anyone wrote,
  // so both keep the raw text rather than inventing a number for it
  const parsed = Number(raw);

  return raw.trim() !== '' && Number.isFinite(parsed) ? parsed : raw;
}

export class MysqlServerResponseMapper extends ServerResponseMapper {
  public read(data: any) {
    // MySQL has no RETURNING; the identity value is all it reports.
    return {
      LastInsertId: data?.LastInsertId ?? 0,
      RowsAffected: data?.RowsAffected ?? 0,
      Returning: [] as any[],
    };
  }

  /** MySQL's own rule, in docs/orm-mysql/04-inserts-and-generated-keys.md. */
  public insertedKeys(response: unknown, insert: InsertQueryBuilder): Array<Record<string, unknown>> | undefined {
    return mysqlInsertedKeys(this.read(response), response, insert);
  }
}

@SqlDialect(MYSQL_SQL_DIALECT)
@Injectable('orm-driver-mysql')
@NewInstance()
export class MySqlOrmDriver extends SqlDriver {
  protected Pool: mysql.Pool;

  /** The `SET time_zone` outcome of each pooled connection, keyed by the connection. */
  private readonly sessionZones = new WeakMap<object, Promise<Error | null>>();

  /** The `auto_increment_increment` of each pooled connection, kept current by the server's session tracker. */
  private readonly autoIncrementSteps = new WeakMap<object, number>();

  private _sessionZone?: IMySqlSessionZone;
  // `_executionId` went with the per-driver query timing master centralised.
  // `TransactionStorage` is no longer declared here either — it moved up to OrmDriver so
  // ambient-connection propagation is part of the contract rather than a MySQL detail.

  /**
   * MySQL/InnoDB honours all four standard levels.
   */
  public readonly SupportedIsolationLevels: IsolationLevel[] = ['READ UNCOMMITTED', 'READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE'];

  /** The server's prepared-statement limit; mysql2 binds client-side, where only max_allowed_packet caps it. */
  public readonly MaxBindings = 65535;

  /**
   * DECIMAL/NUMERIC comes back from mysql2 as a STRING, not a number: it parses them with
   * readLengthCodedString unless `decimalNumbers` is on ( see connect() below - it is off by
   * default and turning it on is a bad idea, because above 2^53 we lose exactly the precision
   * DECIMAL exists to protect ). No converter along the way changes that, so the RESPONSE
   * schema has to say the same thing as the runtime, or client-side validation fails on every
   * single row.
   *
   * Declared here rather than in the shared @spinajs/orm map, because it is a fact about THIS
   * driver: tedious and sqlite hand DECIMAL back as a number. It applies to reads only - on
   * the request side ( `@Body()` ) DECIMAL stays a number, as it always was.
   */
  public readonly ResponseSchemaTypes: Readonly<Record<string, unknown>> = {
    decimal: { type: 'string' },
    newdecimal: { type: 'string' },
    numeric: { type: 'string' },
  };

  public executeOnDb(stmt: string, params: any[], context: QueryContext): Promise<any> {
    // Reads and writes are both retried: `withReconnect` only re-runs on transport failures,
    // where the statement provably never reached the server.
    const bound = this.toDriverParams(params);
    return this.withSessionSettings(() => this.withReconnect(() => this._executeOnDbOnce(stmt, bound, context)));
  }

  public async explain(sql: string, bindings: unknown[], rawSql = true): Promise<QueryPlan> {
    return normalizeMysqlPlan(await this.runExplain('EXPLAIN FORMAT=JSON', sql, bindings, rawSql));
  }

  /**
   * True when the error means the transport died rather than the statement being wrong.
   */
  protected isRetryableError(err: unknown): boolean {
    // Inside a transaction the connection carried uncommitted state. Reconnecting and replaying
    // one statement would silently apply it OUTSIDE the transaction, so the error must surface.
    if (this.CurrentTransaction) {
      return false;
    }

    if (super.isRetryableError(err)) {
      return true;
    }

    // mysql2 marks connection-level failures fatal; a fatal error means the connection is gone
    // regardless of which code came with it.
    let current: any = err;
    let depth = 0;
    while (current && depth < 5) {
      if (current.fatal === true) {
        return true;
      }
      current = current.inner ?? current.cause;
      depth++;
    }

    return false;
  }

  protected _executeOnDbOnce(stmt: string, params: any[], context: QueryContext): Promise<any> {
    const self = this;

    // Check if we're inside a transaction context and use that connection.
    // The context comes from the base driver, so `connection` is typed loosely there; only
    // this driver's `_begin` ever populates it, and it always puts a PoolConnection in.
    // An ended transaction's context is none: its connection is back in the pool.
    const txContext = this.CurrentTransaction as IMySqlTransactionContext | undefined;

    return new Promise((resolve, reject) => {
      const fail = (err: unknown) =>
        reject(
          mapMySqlError(
            err,
            {
              Host: self.Options.Host,
              User: self.Options.User,
              Name: self.Options.Name,
            },
            stmt,
            params,
          ),
        );

      const run = (queryable: mysql.Pool | PoolConnection, done: () => void) => {
        try {
          queryable.query(stmt, params, function (err, results) {
            done();

            if (err) {
              if (txContext !== undefined && queryable === txContext.connection) {
                void self.noteServerRollback(txContext, err).finally(() => fail(err));
                return;
              }
              return fail(err);
            }

            self.noteAutoIncrementStep(queryable, results);

            switch (context) {
              case QueryContext.Update:
              case QueryContext.Delete:
                resolve({
                  RowsAffected: (results as any as OkPacket).affectedRows,
                });
                break;
              case QueryContext.Insert:
              case QueryContext.Upsert:
                resolve({
                  RowsAffected: (results as any as OkPacket).affectedRows,
                  LastInsertId: (results as any as OkPacket).insertId,
                  Returning: [],
                  AutoIncrementStep: self.autoIncrementSteps.get(queryable),
                });
                break;
              default:
                resolve(results);
                break;
            }
          });
        } catch (err) {
          // A synchronous throw would otherwise strand the connection outside the pool.
          done();
          fail(err);
        }
      };

      if (txContext?.connection) {
        const refused = this.refusedByServer(txContext);
        if (refused !== undefined) {
          reject(refused);
          return;
        }
        // A transaction owns its connection for its whole lifetime — releasing it after one
        // statement would hand the rest of the transaction to a different connection.
        run(txContext.connection, () => undefined);
        return;
      }

      void (async () => {
        let connection: PoolConnection;
        try {
          connection = await this.acquireConnection();
        } catch (err) {
          fail(err);
          return;
        }

        let released = false;
        run(connection, () => {
          if (released) {
            return;
          }
          released = true;
          connection.release();
        });
      })();
    });
  }

  /**
   * The rows of one statement as mysql2 emits them, with the connection paused while a batch waits. A connection whose
   * result has ended goes back to the pool; one left before that is destroyed together with its socket.
   */
  public async *executeStreamOnDb(stmt: string, params: unknown[], options: { batchSize: number }): AsyncGenerator<unknown> {
    const bound = this.toDriverParams(params);
    const connection = await this.acquireConnection();
    const queue = new RowQueue(connection, options.batchSize);

    try {
      connection
        .query(stmt, bound)
        .on('result', (row: unknown) => queue.push(row))
        .on('error', (err: unknown) => queue.fail(mapMySqlError(err, { Host: this.Options.Host, User: this.Options.User, Name: this.Options.Name }, stmt, params)))
        .on('end', () => queue.end());
      yield* queue.read();
    } finally {
      if (queue.finished) {
        connection.release();
      } else {
        connection.destroy();
        // mysql2's destroy() only half-closes the socket; a paused one never reads the rest, so the server would keep
        // sending until net_write_timeout
        (connection as unknown as { stream?: Duplex }).stream?.destroy();
      }
    }
  }

  /**
   * Acquiring is the part that queues when the pool is saturated, so it is the part worth timing. Taking the connection
   * explicitly, instead of letting `Pool.query` do it out of sight, is what makes `orm_pool_acquire_seconds` a real number.
   */
  private acquireConnection(): Promise<PoolConnection> {
    const acquireStart = process.hrtime.bigint();
    return new Promise((resolve, reject) => {
      this.acquire((err, connection) => {
        this.observeAcquireSeconds(Number(process.hrtime.bigint() - acquireStart) / 1e9);
        if (err || !connection) {
          reject(err ?? new Error(`mysql pool of ${this.Options.Name} returned no connection`));
          return;
        }
        resolve(connection);
      });
    });
  }

  public supportedFeatures(): ISupportedFeature {
    return { events: true, insertReturning: false, nativeJson: true, concurrentTransactions: true, streaming: true, upsertGuard: true };
  }

  /** The zone of this connection's datetimes, from its `TimeZone` option. */
  public get SessionZone(): IMySqlSessionZone {
    this._sessionZone ??= mySqlSessionZone(this.Options.TimeZone, this.Options.Name);
    return this._sessionZone;
  }

  public resolve() {
    super.resolve();

    const zone = this.SessionZone;
    this.Container.register(() => new MySqlDatetimeValueConverter(zone.Wall)).as(DatetimeValueConverter);

    this.Container.register(MySqlTableExistsCompiler).as(TableExistsCompiler);
    this.Container.register(MySqlSchemaExistsCompiler).as(SchemaExistsCompiler);
    this.Container.register(MySqlTablesInCompiler).as(TablesInCompiler);
    this.Container.register(MysqlServerResponseMapper).as(ServerResponseMapper);

    // FIND_IN_SET moved here out of @spinajs/orm-sql, where every other driver
    // inherited it and produced SQL their database has no function for.
    this.Container.register(MySqlInSetStatement).as(InSetStatement);
    this.Container.register(MySqlTextWrapper).as(TextWrapper);

    /**
     * The MySQL dialect, registered where it belongs.
     *
     * These classes are implemented in `@spinajs/orm-sql` and used to be registered by
     * its `SqlDriver` — so every driver that did not override them inherited MySQL's
     * SQL under a neutral class name. They emit `ON DUPLICATE KEY UPDATE`,
     * `AUTO_INCREMENT`, `CHANGE COLUMN`, `CREATE EVENT`, MySQL trigger syntax and
     * `CURRENT_DATE()`; MySQL is the database that understands all of it.
     */
    this.Container.register(BacktickIdentifierQuoter).as(IdentifierQuoter);
    this.Container.register(zone.Wall === 'utc' ? MySqlSqlExpressions : MySqlSessionSqlExpressions).as(SqlExpressions);
    this.Container.register(SqlOnDuplicateQueryCompiler).as(OnDuplicateQueryCompiler);
    this.Container.register(MySqlTableKeyOperations).as(TableKeyOperations);
    this.Container.register(MySqlColumnQueryCompiler).as(ColumnQueryCompiler);
    this.Container.register(SqlAlterColumnQueryCompiler).as(AlterColumnQueryCompiler);
    this.Container.register(SqlAlterTableQueryCompiler).as(AlterTableQueryCompiler);
    this.Container.register(SqlTableCloneQueryCompiler).as(TableCloneQueryCompiler);
    this.Container.register(SqlLimitQueryCompiler).as(LimitQueryCompiler);
    this.Container.register(SqlTruncateTableQueryCompiler).as(TruncateTableQueryCompiler);
    this.Container.register(SqlDefaultValueBuilder).as(DefaultValueBuilder);
    this.Container.register(zone.Wall === 'utc' ? MySqlNowExpression : MySqlSessionNowExpression).as(NowExpression);
    this.Container.register(SqlDropEventQueryCompiler).as(DropEventQueryCompiler);
    this.Container.register(SqlEventQueryCompiler).as(EventQueryCompiler);

    this.Container.register(MySqlCreateViewCompiler).as(CreateViewCompiler);
    this.Container.register(MySqlInsertQueryCompiler).as(InsertQueryCompiler);
    this.Container.register(MySqlSelectQueryCompiler).as(SelectQueryCompiler);
    this.Container.register(MySqlLiteralQuoter).as(LiteralQuoter);

    this.Container.register(MySqlMigrationLock).as(MigrationLock);
  }

  /**
   * mysql2 keeps its pool bookkeeping on the internal `_allConnections` / `_freeConnections` /
   * `_connectionQueue` lists. They are not public API, so every read is guarded — a mysql2
   * upgrade that renames them degrades to zeros rather than crashing the health check.
   */
  public poolMetrics(): IPoolMetrics {
    const pool = this.Pool as any;

    const size = pool?._allConnections?.length ?? 0;
    const free = pool?._freeConnections?.length ?? 0;

    return {
      Size: size,
      InUse: Math.max(size - free, 0),
      Waiting: pool?._connectionQueue?.length ?? 0,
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

  /**
   * The mysql2 pool settings of this connection. `Options` is handed to mysql2 as is ( `ssl`, ... ); the keys
   * that have their own setting ( Host, Pool.*, Encoding ) win over it, and so does `timezone`, the zone mysql2
   * writes and reads DATETIME and TIMESTAMP in, taken from `TimeZone`.
   */
  protected poolConfig(): PoolOptions {
    const pool = this.resolvedPoolOptions();

    return {
      ...(this.Options.Options ?? {}),
      host: this.Options.Host,
      user: this.Options.User,
      password: this.Options.Password,
      port: this.Options.Port,
      database: this.Options.Database,
      ...(this.Options.Encoding ? { charset: this.Options.Encoding } : {}),
      waitForConnections: true,
      connectionLimit: pool.Max,
      // mysql2's `maxIdle` is a CEILING on idle connections, not a floor, and it never
      // pre-warms the pool — so there is no direct equivalent of `Pool.Min`. Passing Min
      // straight through would set maxIdle to 0 by default and make mysql2 destroy every
      // released connection, i.e. disable pooling. Instead: an explicit Min becomes the
      // number of connections we let sit idle; Min = 0 keeps mysql2's own default (Max).
      maxIdle: pool.Min > 0 ? pool.Min : pool.Max,
      idleTimeout: pool.IdleTimeout,
      queueLimit: 0,
      timezone: this.SessionZone.Driver,
      // `decimalNumbers` stays OFF (mysql2's default): DECIMAL/NEWDECIMAL comes back as
      // a string, because above 2^53 a float loses exactly the precision DECIMAL is
      // there to keep. Whoever turns it on must also change `ResponseSchemaTypes` at the
      // top of this class - otherwise OpenAPI starts lying about the type and client-side
      // response validation fails on every row.
    };
  }

  /**
   * A connection of this database outside the pool, so a pool reconnect leaves it alone. The caller ends it.
   *
   * @param programName - its `program_name` connection attribute, shown in `performance_schema.session_connect_attrs`
   */
  public async openDedicatedConnection(programName?: string): Promise<PromiseConnection> {
    const options = this.dedicatedConnectionOptions();
    const connection = mysql.createConnection(programName ? { ...options, connectAttributes: { ...options.connectAttributes, program_name: programName } } : options);
    // unhandled, a fatal 'error' while the connection is idle kills the process; its holder learns of it on the next query
    connection.on('error', (err) => {
      this.Log?.warn({ error: err, connection: this.Options.Name }, 'mysql dedicated connection error for ${connection}');
    });

    const promised = connection.promise();
    await promised.connect();

    if (!options.charset) {
      try {
        await promised.query(SET_SESSION_COLLATION);
      } catch (err) {
        this.warnSessionCollation(err);
      }
    }

    const zone = this.SessionZone.Session;
    if (zone) {
      try {
        await promised.query(`SET time_zone = '${zone}'`);
      } catch (err) {
        connection.destroy();
        throw new Error(`could not set the session time zone of connection ${this.Options.Name} to ${zone}: ${(err as Error).message}`, { cause: err });
      }
    }

    return promised;
  }

  protected dedicatedConnectionOptions(): ConnectionOptions {
    return this.poolConfig();
  }

  /**
   * NOW(), CURRENT_TIMESTAMP and TIMESTAMP columns follow the session zone, so a `TimeZone` other than `SYSTEM`
   * is set on every new pooled connection. `SYSTEM` sends nothing and keeps the server's zone.
   */
  protected pinSessionZone(pool: mysql.Pool): void {
    const zone = this.SessionZone.Session;
    if (!zone) {
      return;
    }

    pool.on('connection', (connection) => {
      // Resolves to the error, not rejects: nobody may await it before the SET answers.
      this.sessionZones.set(
        connection,
        new Promise((resolve) => connection.query(`SET time_zone = '${zone}'`, (err) => resolve(err ?? null))),
      );
    });
  }

  /**
   * Without a `charset` mysql2 opens the session in utf8mb4_unicode_ci, while columns created without COLLATE get the
   * database's default collation (utf8mb4_0900_ai_ci on a default MySQL 8). A CAST(… AS CHAR) takes the session
   * collation, and comparing it with such a column fails with "Illegal mix of collations", so the session follows the
   * database's default collation instead.
   *
   * The SET is queued from the pool's synchronous 'connection' event, ahead of the borrower's statements. A failed SET
   * leaves the connection as mysql2 opened it rather than destroying it: that is the session every connection had
   * before, and only its mixed-collation compares can fail.
   */
  protected pinSessionCollation(pool: mysql.Pool, config: PoolOptions): void {
    if (config.charset) {
      return;
    }

    pool.on('connection', (connection) => {
      connection.query(SET_SESSION_COLLATION, (err) => {
        if (err) {
          this.warnSessionCollation(err);
        }
      });
    });
  }

  private warnSessionCollation(err: unknown): void {
    this.Log?.warn({ error: err, connection: this.Options.Name }, `could not set the session collation of connection ${this.Options.Name}; a compare of a cast to text with a column may fail on this connection`);
  }

  /**
   * A multi-row insert's keys advance by the session's `auto_increment_increment`, which any statement on the connection
   * can change; the tracker reports each change in the OK packet of the statement that made it, so no insert has to ask.
   */
  protected trackAutoIncrementStep(pool: mysql.Pool): void {
    pool.on('connection', (connection) => {
      connection.query(TRACK_AUTO_INCREMENT_STEP, (err, results) => {
        if (!err) {
          this.noteAutoIncrementStep(connection, results);
        }
      });
    });
  }

  private noteAutoIncrementStep(connection: object, results: unknown): void {
    const step = reportedAutoIncrementStep(results);
    if (step === null) {
      this.autoIncrementSteps.delete(connection);
    } else if (step !== undefined) {
      this.autoIncrementSteps.set(connection, step);
    }
  }

  /**
   * Takes a pooled connection once its session zone is set. A connection whose `SET time_zone` failed is destroyed
   * and the acquire fails: a statement on it would read and stamp datetimes in the server's zone.
   */
  protected acquire(done: (err: Error | null, connection?: PoolConnection) => void, pool: mysql.Pool = this.Pool): void {
    pool.getConnection((err, connection) => {
      if (err) {
        done(err);
        return;
      }

      const pinned = this.sessionZones.get(connection) ?? Promise.resolve(null);
      void (async () => {
        const zoneErr = await pinned;
        if (!zoneErr) {
          done(null, connection);
          return;
        }

        this.sessionZones.delete(connection);
        connection.destroy();
        done(new Error(`could not set the session time zone of connection ${this.Options.Name} to ${this.SessionZone.Session}: ${zoneErr.message}`, { cause: zoneErr }));
      })();
    });
  }

  /**
   * Creates a pool and proves it with one real connection. A pool that cannot connect is ended
   * and never becomes `this.Pool`.
   */
  protected openPool(config: PoolOptions): Promise<mysql.Pool> {
    return new Promise((resolve, reject) => {
      const pool = mysql.createPool(config);
      this.pinSessionCollation(pool, config);
      this.pinSessionZone(pool);
      this.trackAutoIncrementStep(pool);

      this.acquire((err, connection) => {
        if (err) {
          pool.end(() => reject(err));
          return;
        }

        connection!.release();
        resolve(pool);
      }, pool);
    });
  }

  /**
   * Makes `pool` the driver's pool and ends the one it replaces once every connection that pool
   * lent out is back: a transaction still running on it must not lose its connection because
   * another statement triggered a reconnect. Connections that died are dropped from mysql2's
   * list without a release event, hence the poll instead of a `release` listener.
   */
  protected replacePool(pool: mysql.Pool, onPreviousEnded?: () => void): void {
    const previous = this.Pool;
    this.Pool = pool;

    if (!previous) {
      onPreviousEnded?.();
      return;
    }

    const internals = previous as any;
    const endIfIdle = () => {
      if ((internals._allConnections?.length ?? 0) > (internals._freeConnections?.length ?? 0)) {
        return false;
      }

      previous.end(() => onPreviousEnded?.());
      return true;
    };

    if (endIfIdle()) {
      return;
    }

    const timer = setInterval(() => {
      if (endIfIdle()) {
        clearInterval(timer);
      }
    }, 1000);
    timer.unref();
  }

  public async connect(): Promise<OrmDriver> {
    const pool = await this.openPool(this.poolConfig());

    this.replacePool(pool);
    this.setState(ConnectionState.Connected);

    return this;
  }

  public disconnect(): Promise<OrmDriver> {
    this.stopHealthCheck();
    this.setState(ConnectionState.Disconnected);

    return new Promise((resolve, reject) => {
      if (!this.Pool) {
        resolve(this);
        return;
      }

      this.Pool.end((err) => {
        if (err) {
          reject(err);
        } else {
          this.Pool = null as any;
          resolve(this);
        }
      });
    });
  }

  /**
   * `LOCK TABLES` would commit the open transaction, so this is a locking read of every row: its next-key
   * locks keep writers out until commit under REPEATABLE READ (the InnoDB default). Exclusive, because
   * InnoDB may count through a secondary index and puts shared locks on that index only, where an update
   * of an unindexed column never looks; exclusive locks also reach the clustered records. Plain reads are
   * not locking reads and go on.
   */
  public async lockTableShared(table: string): Promise<void> {
    this.assertInTransaction('lockTableShared');
    await this.schema().raw(`SELECT COUNT(*) FROM ${this.Container.resolve(IdentifierQuoter).quoteQualified(table)} FOR UPDATE`);
  }

  public async tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    const dbSchema = schema ?? this.Options.Database;

    if (!dbSchema) {
      throw new OrmException(`Cannot read table info for '${name}': no schema/database configured for this connection ( pass a schema or set Options.Database )`);
    }

    // backtick-quote an identifier, escaping embedded backticks by doubling them
    const escapeId = (id: string) => '`' + String(id).replace(/`/g, '``') + '`';

    // ORDER BY ORDINAL_POSITION is not decoration. Without it MySQL is free to return the rows
    // in any order — and does: the same table came back as (Code, TenantId) in one run and
    // (TenantId, Code) in the next. Column order is part of what a table descriptor means, so
    // it has to be the table's own order, not whatever the optimizer produced this time.
    const tblInfo = (await this.executeOnDb(`SELECT * FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME=? AND TABLE_SCHEMA=? ORDER BY ORDINAL_POSITION`, [name, dbSchema], QueryContext.Select)) as ITableColumnInfo;
    const isView = (await this.executeOnDb(`SHOW FULL TABLES FROM ${escapeId(dbSchema)} WHERE ${escapeId(`Tables_in_${dbSchema}`)}=?`, [name], QueryContext.Select)) as ITableTypeInfo[];
    let indexInfo: IIndexInfo[] = [];

    if (!isView || isView.length === 0) {
      this.Log.trace({ schema: dbSchema, table: name }, 'Table ${schema}.${table} does not exist.');
      return null as any;
    }

    if (!tblInfo || !Array.isArray(tblInfo) || tblInfo.length === 0) {
      this.Log.trace({ schema: dbSchema, table: name }, 'Table ${schema}.${table} does not have any columns.');
      return null as any;
    }

    if (isView && isView[0].Table_type === 'VIEW') {
      this.Log.trace({ schema: dbSchema, table: name }, 'Table ${schema}.${table} is a VIEW and dont have indexes set.');
    } else {
      indexInfo = (await this.executeOnDb(`SHOW INDEXES FROM ${escapeId(name)} FROM ${escapeId(dbSchema)}`, [], QueryContext.Select)) as IIndexInfo[];
    }

    return tblInfo.map((r: ITableColumnInfo) => {
      const isPrimary = indexInfo.find((c) => c.Key_name === 'PRIMARY' && c.Column_name === r.COLUMN_NAME) !== undefined;
      const sUnique = indexInfo.find((c) => c.Non_unique === 0 && c.Column_name === r.COLUMN_NAME) !== undefined;
      return {
        Type: r.DATA_TYPE,
        MaxLength: -1,
        Comment: '',
        DefaultValue: parseColumnDefault(r.COLUMN_DEFAULT, r.DATA_TYPE),
        NativeType: r.DATA_TYPE,
        Unsigned: false,
        Nullable: r.IS_NULLABLE === 'YES',
        PrimaryKey: isPrimary,
        Uuid: false,
        Ignore: false,
        IsForeignKey: false,
        Virtual: false,
        ForeignKeyDescription: null as any,
        AutoIncrement: r.EXTRA.includes('auto_increment'),
        Name: r.COLUMN_NAME,
        Aggregate: false,
        Converter: null as any,
        Schema: schema ? schema : this.Options.Database,
        Unique: sUnique,
      };
    });
  }

  public async tableIndexes(name: string, schema?: string): Promise<LiveIndex[]> {
    const rows = (await this.executeOnDb(
      `SELECT INDEX_NAME AS name, COLUMN_NAME AS col, NON_UNIQUE AS non_unique, SUB_PART AS sub_part
       FROM INFORMATION_SCHEMA.STATISTICS
       WHERE TABLE_NAME = ? AND TABLE_SCHEMA = ?
       ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
      [name, this.introspectedSchema(schema)],
      QueryContext.Select,
    )) as Array<{ name: string; col: string | null; non_unique: number | string; sub_part: number | string | null }>;

    // A functional index part has no column name; SUB_PART is the length of a prefix part.
    return groupIndexColumns(rows.map((r) => ({ name: r.name, column: r.col, unique: Number(r.non_unique) === 0, primary: r.name === 'PRIMARY', prefix: r.sub_part !== null })));
  }

  public async tableForeignKeys(name: string, schema?: string): Promise<LiveForeignKey[]> {
    const rows = (await this.executeOnDb(
      `SELECT k.CONSTRAINT_NAME AS name, k.COLUMN_NAME AS col, k.REFERENCED_TABLE_NAME AS ref_table, k.REFERENCED_COLUMN_NAME AS ref_col, r.DELETE_RULE AS on_delete, r.UPDATE_RULE AS on_update
       FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE k
       JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
       WHERE k.TABLE_NAME = ? AND k.TABLE_SCHEMA = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL
       ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
      [name, this.introspectedSchema(schema)],
      QueryContext.Select,
    )) as Array<{ name: string; col: string; ref_table: string; ref_col: string; on_delete: string; on_update: string }>;

    return rows.map((r) => ({ name: r.name, column: r.col, table: r.ref_table, references: r.ref_col, onDelete: referentialRule(r.on_delete), onUpdate: referentialRule(r.on_update) }));
  }

  private introspectedSchema(schema?: string): string {
    const dbSchema = schema ?? this.Options.Database;
    if (!dbSchema) {
      throw new OrmException('Cannot read indexes or foreign keys: no schema/database configured for this connection ( pass a schema or set Options.Database )');
    }
    return dbSchema;
  }

  /**
   * Narrows a transaction context to this driver's. The base class only ever hands
   * us contexts this driver's own `_begin` produced, so the cast is safe.
   */
  private mysqlContext(ctx: ITransactionContext): IMySqlTransactionContext {
    return ctx as IMySqlTransactionContext;
  }

  private txConnection(ctx: ITransactionContext): PoolConnection {
    return this.mysqlContext(ctx).connection;
  }

  /**
   * Runs a statement on the transaction's own connection, bypassing the ambient-context lookup
   * in `executeOnDb`. Transaction control statements must never land on a pooled connection
   * other than their own.
   */
  private runOnConnection(connection: PoolConnection, stmt: string): Promise<void> {
    return new Promise((resolve, reject) => {
      connection.query(stmt, (err) => (err ? reject(err) : resolve()));
    });
  }

  protected async _begin(options?: ITransactionOptions): Promise<ITransactionContext> {
    const connection = await new Promise<PoolConnection>((resolve, reject) => {
      this.acquire((err, acquired) => (err ? reject(err) : resolve(acquired!)));
    });

    if (options?.isolation) {
      try {
        // isolation levels are a fixed, validated enum — never caller-supplied free text
        await this.runOnConnection(connection, `SET TRANSACTION ISOLATION LEVEL ${options.isolation}`);
      } catch (err) {
        connection.release();
        throw err;
      }
    }

    try {
      // After a deadlock InnoDB has rolled the transaction back; with autocommit on, a statement already queued
      // behind the failed one would commit on its own. With it off, that statement opens an implicit transaction
      // that the driver's ROLLBACK discards.
      await this.runOnConnection(connection, 'SET autocommit = 0');
      await new Promise<void>((resolve, reject) => {
        connection.beginTransaction((err) => (err ? reject(err) : resolve()));
      });
    } catch (err) {
      // a half-set session is never pooled
      connection.destroy();
      throw err;
    }

    return { connection, depth: 0 };
  }

  protected _commit(ctx: ITransactionContext): Promise<void> {
    const tx = this.mysqlContext(ctx);
    const refused = this.refusedByServer(tx);
    if (refused !== undefined) return Promise.reject(refused);

    return new Promise((resolve, reject) => {
      tx.connection.commit((err) => {
        if (err) return reject(err);
        tx.ended = true;
        resolve();
      });
    });
  }

  protected _rollback(ctx: ITransactionContext): Promise<void> {
    const tx = this.mysqlContext(ctx);
    return new Promise((resolve, reject) => {
      tx.connection.rollback((err) => {
        if (err) return reject(err);
        tx.ended = true;
        resolve();
      });
    });
  }

  // savepoint names cannot be bound parameters, so they are inlined through the identifier
  // escaper rather than passed as `?`
  protected _savepoint(ctx: ITransactionContext, name: string): Promise<void> {
    const refused = this.refusedByServer(this.mysqlContext(ctx));
    return refused !== undefined ? Promise.reject(refused) : this.runOnConnection(this.txConnection(ctx), `SAVEPOINT ${escapeIdentifier(name)}`);
  }

  protected _releaseSavepoint(ctx: ITransactionContext, name: string): Promise<void> {
    const refused = this.refusedByServer(this.mysqlContext(ctx));
    return refused !== undefined ? Promise.reject(refused) : this.runOnConnection(this.txConnection(ctx), `RELEASE SAVEPOINT ${escapeIdentifier(name)}`);
  }

  protected _rollbackToSavepoint(ctx: ITransactionContext, name: string): Promise<void> {
    // the server dropped the savepoint with the transaction: the caller keeps the error that ended it
    if (this.refusedByServer(this.mysqlContext(ctx)) !== undefined) return Promise.resolve();
    return this.runOnConnection(this.txConnection(ctx), `ROLLBACK TO SAVEPOINT ${escapeIdentifier(name)}`);
  }

  /**
   * Restoring autocommit commits a transaction that is still open, so it is sent only after COMMIT or ROLLBACK answered.
   * A connection whose restore was not confirmed is destroyed: left at autocommit 0 in the pool, it would never commit
   * a write of its next user.
   */
  protected async _dispose(ctx: ITransactionContext): Promise<void> {
    const { connection, ended } = this.mysqlContext(ctx);
    const restored =
      ended === true &&
      (await this.restoreAutocommit(connection).then(
        () => true,
        () => false,
      ));
    if (restored) connection.release();
    else connection.destroy();
  }

  /** Puts the session of a transaction that ended back into autocommit, the mode every statement outside a transaction expects. */
  protected restoreAutocommit(connection: PoolConnection): Promise<void> {
    return this.runOnConnection(connection, 'SET autocommit = 1');
  }

  /** The error every later statement, savepoint and commit of a transaction the server rolled back gets; `undefined` while it did not. */
  private refusedByServer(ctx: IMySqlTransactionContext): TransactionAborted | undefined {
    const cause = ctx.rolledBackBy;
    if (cause === undefined) return undefined;
    return new TransactionAborted(
      `transaction on connection ${this.Options.Name} was rolled back by MySQL when a statement failed with errno ${String(errnoOf(cause))} (a deadlock, a full lock table, or a lock wait timeout under innodb_rollback_on_timeout); the transaction is over: its later statements are refused and it cannot commit; retry the whole transaction, not the statement`,
      cause,
    );
  }

  private async noteServerRollback(ctx: IMySqlTransactionContext, err: unknown): Promise<void> {
    const errno = errnoOf(err);
    if (errno === ER_LOCK_DEADLOCK || errno === ER_LOCK_TABLE_FULL || (errno === ER_LOCK_WAIT_TIMEOUT && (await this.rollsBackOnTimeout(ctx.connection)))) {
      ctx.rolledBackBy = err;
    }
  }

  /** The error does not tell; the variable is global and fixed at server start. A failed read counts as "rolled back". */
  private rollsBackOnTimeout(connection: PoolConnection): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        connection.query('SELECT @@innodb_rollback_on_timeout AS on_timeout', (err, rows) => {
          const first: unknown = Array.isArray(rows) ? rows[0] : undefined;
          const value = typeof first === 'object' && first !== null && 'on_timeout' in first ? first.on_timeout : undefined;
          resolve(err !== null || Number(value) === 1);
        });
      } catch {
        // a query that throws synchronously (a destroyed connection) must still settle the failed statement
        resolve(true);
      }
    });
  }
}

@SqlDialect(MYSQL_SQL_DIALECT)
@Injectable('orm-driver-mysql-ssh')
@NewInstance()
export class MySqlSSHOrmDriver extends MySqlOrmDriver {
  protected SshClient: SSHClient;

  public resolve() {
    super.resolve();

    if (!this.Options.SSH) {
      throw new OrmException(`SSH options are not set for MySqlSSHOrmDriver`);
    }

    if (!fs.existsSync(this.Options.SSH.PrivateKey)) {
      throw new OrmException(`SSH private key file ${this.Options.SSH.PrivateKey} does not exist`);
    }
  }

  public async disconnect() {
    await super.disconnect();

    if (this.SshClient) {
      this.SshClient.end();
    }

    return this;
  }

  public async connect(): Promise<OrmDriver> {
    const client = await this.openSshClient();
    let pool: mysql.Pool;

    try {
      // a function, not a stream: mysql2 calls it once per pooled connection, and every
      // connection needs its own forwarded channel
      pool = await this.openPool({ ...this.poolConfig(), stream: () => this.forwardedStream(client) } as PoolOptions);
    } catch (err) {
      client.end();
      throw err;
    }

    const previousClient = this.SshClient;
    this.SshClient = client;
    this.replacePool(pool, () => {
      if (previousClient && previousClient !== client) {
        previousClient.end();
      }
    });
    this.setState(ConnectionState.Connected);

    return this;
  }

  protected dedicatedConnectionOptions(): ConnectionOptions {
    return { ...super.dedicatedConnectionOptions(), stream: this.forwardedStream(this.SshClient) };
  }

  private openSshClient(): Promise<SSHClient> {
    return new Promise((resolve, reject) => {
      const client = new SSHClient();

      client.on('ready', () => resolve(client));

      // stays attached after `ready`: an 'error' with no listener would crash the process
      client.on('error', (err) => {
        reject(err);
      });

      client.connect({
        host: this.Options.SSH!.Host,
        port: this.Options.SSH!.Port,
        username: this.Options.SSH!.User,
        privateKey: fs.readFileSync(this.Options.SSH!.PrivateKey),
      });
    });
  }

  /**
   * mysql2 takes a connection's stream synchronously, while an SSH channel opens asynchronously,
   * so the connection gets a proxy that the channel is piped into once the forward is open.
   */
  private forwardedStream(client: SSHClient): Duplex {
    const toServer = new PassThrough();
    const fromServer = new PassThrough();
    const proxy = Duplex.from({ writable: toServer, readable: fromServer });

    client.forwardOut('127.0.0.1', 0, this.Options.Host!, this.Options.Port ?? 3306, (err, channel) => {
      if (err) {
        proxy.destroy(err);
        return;
      }

      if (proxy.destroyed) {
        channel.close();
        return;
      }

      channel.on('error', (channelErr: Error) => proxy.destroy(channelErr));
      proxy.once('close', () => channel.close());
      toServer.pipe(channel).pipe(fromServer);
    });

    return proxy;
  }
}
