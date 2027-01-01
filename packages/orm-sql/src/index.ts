import { SqlTableAliasCompiler, SqlSelectQueryCompiler, SqlUpdateQueryCompiler, SqlDeleteQueryCompiler, SqlInsertQueryCompiler, SqlTableQueryCompiler, SqlOrderByQueryCompiler, SqlIndexQueryCompiler, SqlForeignKeyQueryCompiler, SqlDropTableQueryCompiler, SqlRawSchemaQueryCompiler, SqlDropViewQueryCompiler, SqlCreateDatabaseQueryCompiler, SqlDropDatabaseQueryCompiler, UnsupportedSessionSettingsCompiler, UnsupportedTableCloneCompiler, UnsupportedEventQueryCompiler, UnsupportedDropEventQueryCompiler, UnsupportedCreatePolicyCompiler, UnsupportedDropPolicyCompiler, UnsupportedRowSecurityCompiler } from './compilers.js';
/* eslint-disable prettier/prettier */
import { SqlDatetimeValueConverter, SqlSetConverter, SqlBooleanValueConverter, SqlTimeValueConverter } from './converters.js';
import { SetValueConverter, ColumnCompareStatement, ColumnConditionStatement, GroupByStatement, DateTimeWrapper, DateWrapper, NumberWrapper, TextWrapper, LowerWrapper, OrmDriver, InStatement, InQueryStatement, RawQueryStatement, BetweenStatement, WhereStatement, ColumnStatement, ColumnMethodStatement, ExistsQueryStatement, ColumnRawStatement, WhereQueryStatement, SelectQueryCompiler, UpdateQueryCompiler, DeleteQueryCompiler, InsertQueryCompiler, TableQueryCompiler, OrderByQueryCompiler, JoinStatement, IndexQueryCompiler, WithRecursiveStatement, ForeignKeyQueryCompiler, TableAliasCompiler, DatetimeValueConverter, DropTableCompiler, QueryContext, Builder, BooleanValueConverter, LazyQueryStatement, TimeValueConverter, InSetStatement, StartsWithStatement, ExactlyStatement, ReadableDatetimeStatement, RawSchemaQueryCompiler, DropViewCompiler, CreateDatabaseCompiler, DropDatabaseCompiler, SessionSettingsQueryCompiler, TableCloneQueryCompiler, EventQueryCompiler, DropEventQueryCompiler, SessionSettingStatement, RoleMembershipStatement, PolicyExistsStatement, CreatePolicyCompiler, DropPolicyCompiler, RowSecurityCompiler, StreamNotSupported, QueryBuilder, statementRecording, trackRawSql, isExplainable, asExecutionBuild, ClockQueryBuilder } from '@spinajs/orm';
import type { ICompilerOutput, IDriverOptions } from '@spinajs/orm';
import { SqlInStatement, SqlRawStatement, SqlBetweenStatement, SqlWhereStatement, SqlColumnStatement, SqlColumnMethodStatement, SqlExistsQueryStatement, SqlInQueryStatement, SqlColumnRawStatement, SqlWhereQueryStatement, SqlColumnCompareStatement, SqlColumnConditionStatement, SqlJoinStatement, SqlWithRecursiveStatement, SqlGroupByStatement, SqlDateTimeWrapper, SqlDateWrapper, SqlNumberWrapper, SqlTextWrapper, SqlLowerWrapper, SqlLazyQueryStatement, SqlInSetStatement, SqlStartsWithStatement, SqlExactlyStatement, SqlReadableDatetimeStatement, UnsupportedSessionSettingStatement, UnsupportedRoleMembershipStatement, UnsupportedPolicyExistsStatement } from './statements.js';
import { Perf } from '@spinajs/log-common';
import { InvalidArgument } from '@spinajs/exceptions';
import { markSpanErrorType } from '@spinajs/tracing';
import { closeStreamCursor, endStatementSpan, failStatementSpan, spanIds, startStatementSpan } from './tracing.js';
import type { StatementTarget } from './tracing.js';
import { DateTime } from 'luxon';
import { SqlClockQueryBuilder } from './clock.js';

export * from './compilers.js';
export * from './builders.js';
export * from './column-sql.js';
export * from './statements.js';
export * from './literals.js';
export * from './views.js';
export * from './converters.js';
export * from './row-queue.js';
export * from './clock.js';

export abstract class SqlDriver extends OrmDriver {
  public abstract executeOnDb(stmt: string | object, params: any[], context: QueryContext): Promise<any[] | any>;

  /** What an error tells about this connection. Not the whole options: they hold the password. */
  protected get ErrorContext(): Partial<IDriverOptions> {
    return { Host: this.Options.Host, User: this.Options.User, Name: this.Options.Name };
  }

  /** Whether `stmt` can be sent twice. `executeSql()` runs any text as a select, so the context alone does not tell. */
  protected isRead(stmt: string, context: QueryContext): boolean {
    // the prefixes `explain()` of the drivers sends: they only plan, while EXPLAIN ANALYZE runs the statement
    const text = stmt.replace(/^EXPLAIN (FORMAT=JSON|\(FORMAT JSON\)) /, '');
    return context === QueryContext.Select && (/^[\s(]*(select|show)\b[^;]*;?\s*$/i.test(text) || isExplainable(text));
  }

  /**
   * Writes the statement to this connection's OWN log source (`orm-driver-<name>`),
   * which is what a query log is routed by - independent of `Perf`, which exists to
   * measure timings and shares its `perf` logger with email and template spans.
   * Enable per connection with a rule, eg:
   *
   *   { name: 'orm-driver-*', level: 'trace', target: 'Console' }
   *
   * Bindings go to the structured fields rather than the message: they routinely
   * hold passwords and personal data, and the message is what lands in plaintext
   * console output.
   */
  protected logQuery(expression: string, bindings: unknown[], builder: Builder<any>) {
    // `Log` is only assigned in OrmDriver.resolve(), so a driver used before it is
    // resolved has none. Logging must never be the thing that breaks a query.
    // The SQL is a printf arg: as the template its `${...}` would be read as placeholders, as a field it prints quoted.
    this.Log?.trace({ sql: expression, bindings, context: String(builder.QueryContext), model: builder.Model?.name }, '%s', expression);
  }

  /**
   * Raw fragments and direct `executeOnDb` calls bind what they are given; a Date or DateTime among
   * those parameters is written the way the dialect stores a datetime column, so raw SQL compares with
   * model-written values.
   */
  protected toDriverParams(params: unknown[] | undefined): unknown[] {
    const isDate = (p: unknown) => p instanceof Date || DateTime.isDateTime(p);
    if (!params || !params.some(isDate)) {
      return params ?? [];
    }

    const converter = this.Container.resolve<DatetimeValueConverter>(DatetimeValueConverter);
    return params.map((p): unknown => (isDate(p) ? converter.toDB(p, null as any, null as any) : p));
  }

  public execute(builder: Builder<any>) {
    try {
      const [compiled, rawSql] = trackRawSql(() => asExecutionBuild(() => builder.toDB()));
      const labels = { driver: String(this.Options.Driver ?? 'unknown'), context: String(builder.QueryContext) };

      if (Array.isArray(compiled)) {
        // Statements must run in order (e.g. CREATE TABLE before dependent INSERT);
        // a pooled driver would otherwise spread them over connections concurrently.
        return (async () => {
          const results: unknown[] = [];
          for (const c of compiled) {
            results.push(await this.executeStatement(builder, c.expression ?? '', c.bindings ?? [], labels, rawSql));
          }
          return results;
        })() as Promise<any>;
      }

      return this.executeStatement(builder, compiled.expression ?? '', compiled.bindings ?? [], labels, rawSql);
    } catch (err: any) {
      this.Log.error({ error: err, model: builder.Model?.name, context: builder.QueryContext }, 'Error during query execution, model: ${model}, context: ${context}');
      throw err;
    }
  }

  /** One compiled statement: the query log, the `orm.query` perf span, the `db.query` trace span and, while a reader asked for it, the statement record. */
  protected async executeStatement(builder: Builder<unknown>, sql: string, bindings: unknown[], labels: Record<string, string>, rawSql = true): ReturnType<SqlDriver['executeOnDb']> {
    this.logQuery(sql, bindings, builder);

    const span = startStatementSpan(sql, this.statementTarget(builder));
    const recorded = statementRecording();
    const started = recorded ? performance.now() : 0;

    try {
      const result = await Perf.measure('orm.query', () => this.executeOnDb(sql, bindings, builder.QueryContext), {
        labels,
        fields: { sql, bindings },
      });

      if (recorded) {
        (builder.Executed ??= []).push({ sql, bindings, rawSql, durationMs: performance.now() - started, driver: this, ...spanIds(span) });
      }
      endStatementSpan(span, result);
      return result;
    } catch (err) {
      failStatementSpan(span, err);
      throw err;
    }
  }

  private statementTarget(builder: Builder<unknown>): StatementTarget {
    return {
      driver: String(this.Options.Driver ?? 'unknown'),
      connection: String(this.Options.Name),
      context: builder.QueryContext,
      table: builder instanceof QueryBuilder && builder.Table ? builder.Table : undefined,
      ansiQuotedIdentifiers: this.ansiQuotedIdentifiers(),
    };
  }

  /**
   * Runs `<prefix> <sql>` as a read on a connection of its own: the slow-query capture calls it on
   * the async path of the query it explains, which may still be inside that query's transaction.
   * A driver without concurrent transactions (sqlite without a read pool, PGlite) cannot run it
   * until the open transaction ends, so never await it inside one. Caller-written SQL (`rawSql`) must
   * pass `isExplainable`; SQL the builder compiled itself is planned as it is.
   */
  protected runExplain(prefix: string, sql: string, bindings: unknown[], rawSql = true): Promise<unknown> {
    if (rawSql && !isExplainable(sql)) {
      return Promise.reject(new InvalidArgument('only a single SELECT or WITH statement can be explained'));
    }

    return this.Transactions.outsideTransaction(() => this.executeOnDb(`${prefix} ${sql}`, bindings, QueryContext.Select));
  }

  public async *executeStream(builder: Builder<any>, options: { batchSize: number }): AsyncGenerator<unknown> {
    if (!(await this.canStreamNatively())) {
      throw new StreamNotSupported(`driver ${this.Options.Driver} cannot hold a cursor here`);
    }

    const done = this.Lifecycle.trackUse();
    try {
      yield* this.streamRows(builder, options);
    } finally {
      done();
    }
  }

  private async *streamRows(builder: Builder<any>, options: { batchSize: number }): AsyncGenerator<unknown> {

    const compiled = asExecutionBuild(() => builder.toDB()) as ICompilerOutput;
    const expression = compiled.expression ?? '';
    const bindings = compiled.bindings ?? [];
    this.logQuery(expression, bindings, builder);

    const rows = this.executeStreamOnDb(expression, bindings, options)[Symbol.asyncIterator]();
    const span = startStatementSpan(expression, this.statementTarget(builder));
    let returned = 0;
    let next: IteratorResult<unknown> | undefined;
    try {
      // the cursor opens on the first read, which is what the perf span measures
      next = await Perf.measure('orm.query', () => rows.next(), {
        labels: { driver: String(this.Options.Driver ?? 'unknown'), context: String(builder.QueryContext) },
        fields: { sql: expression, bindings },
      });
      while (next.done !== true) {
        returned++;
        yield next.value;
        next = await rows.next();
      }
    } catch (err) {
      markSpanErrorType(span, err);
      this.Log.error({ error: err, model: builder.Model?.name, context: builder.QueryContext }, 'Error during stream execution, model: ${model}, context: ${context}');
      throw err;
    } finally {
      try {
        if (next?.done !== true) {
          await closeStreamCursor(rows, span);
        }
      } finally {
        span.setAttribute('db.response.returned_rows', returned);
        span.end();
      }
    }
  }

  /**
   * The cursor over one statement. A driver that sets `supportedFeatures().streaming` overrides it. Only `executeStream` calls it,
   * after `canStreamNatively()`: never inside a transaction or under session settings, so it reads on a pooled connection of its own.
   */
  public executeStreamOnDb(_stmt: string, _params: unknown[], _options: { batchSize: number }): AsyncIterable<unknown> {
    throw new StreamNotSupported(`driver ${this.Options.Driver} cannot stream rows`);
  }

  public resolve() {
    super.resolve();

    this.Container.register(SqlClockQueryBuilder).as(ClockQueryBuilder);
    this.Container.register(SqlInStatement).as(InStatement);
    this.Container.register(SqlRawStatement).as(RawQueryStatement);
    this.Container.register(SqlBetweenStatement).as(BetweenStatement);
    this.Container.register(SqlWhereStatement).as(WhereStatement);
    this.Container.register(SqlColumnStatement).as(ColumnStatement);
    this.Container.register(SqlJoinStatement).as(JoinStatement);
    this.Container.register(SqlColumnMethodStatement).as(ColumnMethodStatement);
    this.Container.register(SqlExistsQueryStatement).as(ExistsQueryStatement);
    this.Container.register(SqlInQueryStatement).as(InQueryStatement);
    this.Container.register(SqlColumnRawStatement).as(ColumnRawStatement);
    this.Container.register(SqlColumnConditionStatement).as(ColumnConditionStatement);
    this.Container.register(SqlWhereQueryStatement).as(WhereQueryStatement);
    this.Container.register(SqlColumnCompareStatement).as(ColumnCompareStatement);
    this.Container.register(SqlWithRecursiveStatement).as(WithRecursiveStatement);
    this.Container.register(SqlGroupByStatement).as(GroupByStatement);
    this.Container.register(SqlDateTimeWrapper).as(DateTimeWrapper);
    this.Container.register(SqlDateWrapper).as(DateWrapper);
    this.Container.register(SqlTextWrapper).as(TextWrapper);
    this.Container.register(SqlNumberWrapper).as(NumberWrapper);
    this.Container.register(SqlLowerWrapper).as(LowerWrapper);
    this.Container.register(SqlLazyQueryStatement).as(LazyQueryStatement);

    this.Container.register(SqlSelectQueryCompiler).as(SelectQueryCompiler);
    this.Container.register(SqlUpdateQueryCompiler).as(UpdateQueryCompiler);
    this.Container.register(SqlDeleteQueryCompiler).as(DeleteQueryCompiler);
    this.Container.register(SqlInsertQueryCompiler).as(InsertQueryCompiler);
    this.Container.register(SqlDropTableQueryCompiler).as(DropTableCompiler);
    this.Container.register(SqlTableQueryCompiler).as(TableQueryCompiler);
    this.Container.register(SqlOrderByQueryCompiler).as(OrderByQueryCompiler);
    this.Container.register(SqlIndexQueryCompiler).as(IndexQueryCompiler);
    this.Container.register(SqlForeignKeyQueryCompiler).as(ForeignKeyQueryCompiler);
    this.Container.register(SqlSetConverter).as(SetValueConverter);
    this.Container.register(SqlTableAliasCompiler).as(TableAliasCompiler);
    this.Container.register(SqlDatetimeValueConverter).as(DatetimeValueConverter);
    this.Container.register(SqlTimeValueConverter).as(TimeValueConverter);
    this.Container.register(SqlBooleanValueConverter).as(BooleanValueConverter);
    this.Container.register(SqlInSetStatement).as(InSetStatement);
    this.Container.register(SqlStartsWithStatement).as(StartsWithStatement);
    this.Container.register(SqlExactlyStatement).as(ExactlyStatement);
    this.Container.register(SqlReadableDatetimeStatement).as(ReadableDatetimeStatement);


    this.Container.register(SqlRawSchemaQueryCompiler).as(RawSchemaQueryCompiler);

    this.Container.register(SqlDropViewQueryCompiler).as(DropViewCompiler);

    this.Container.register(SqlCreateDatabaseQueryCompiler).as(CreateDatabaseCompiler);
    this.Container.register(SqlDropDatabaseQueryCompiler).as(DropDatabaseCompiler);
    this.Container.register(UnsupportedTableCloneCompiler).as(TableCloneQueryCompiler);
    this.Container.register(UnsupportedEventQueryCompiler).as(EventQueryCompiler);
    this.Container.register(UnsupportedDropEventQueryCompiler).as(DropEventQueryCompiler);
    this.Container.register(UnsupportedSessionSettingsCompiler).as(SessionSettingsQueryCompiler);
    this.Container.register(UnsupportedSessionSettingStatement).as(SessionSettingStatement);
    this.Container.register(UnsupportedRoleMembershipStatement).as(RoleMembershipStatement);
    this.Container.register(UnsupportedPolicyExistsStatement).as(PolicyExistsStatement);
    this.Container.register(UnsupportedCreatePolicyCompiler).as(CreatePolicyCompiler);
    this.Container.register(UnsupportedDropPolicyCompiler).as(DropPolicyCompiler);
    this.Container.register(UnsupportedRowSecurityCompiler).as(RowSecurityCompiler);
  }
}
