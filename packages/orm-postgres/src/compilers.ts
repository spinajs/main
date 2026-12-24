/* eslint-disable security/detect-object-injection */
import { NewInstance, Inject, Container, IContainer, Autoinject } from '@spinajs/di';
import { InvalidArgument, MethodNotImplemented, NotSupported } from '@spinajs/exceptions';
import { Logger, Log } from '@spinajs/log';
import { ICompilerOutput, SessionSettingsQueryBuilder, SessionSettingsQueryCompiler, RawQuery, OnDuplicateQueryBuilder, InsertQueryBuilder, TableExistsCompiler, TableExistsQueryBuilder, SchemaExistsCompiler, SchemaExistsQueryBuilder, TablesInCompiler, TablesInQueryBuilder, OrmException, LimitQueryCompiler, LimitBuilder, CreateDatabaseCompiler, CreateDatabaseQueryBuilder, IdentifierQuoter, ColumnQueryCompiler, TableAliasCompiler, CreateViewQueryBuilder, TableCloneQueryCompiler, CloneTableQueryBuilder, CreatePolicyCompiler, CreatePolicyQueryBuilder, DropPolicyCompiler, DropPolicyQueryBuilder, RowSecurityCompiler, RowSecurityQueryBuilder, LiteralQuoter, asExecutionBuild } from '@spinajs/orm';
import { SqlInsertQueryCompiler, SqlColumnQueryCompiler, SqlAlterColumnQueryCompiler, SqlOnDuplicateQueryCompiler, SqlDefaultValueBuilder, escapeStringLiteral, assertCharsetName, SqlCreateViewQueryCompiler, SqlIndexQueryCompiler, SqlWhereCompiler, inlineBindings } from '@spinajs/orm-sql';
import _ from 'lodash';
import { POSTGRES_NOW_SQL } from './clock.js';
import { policiesExist } from './catalog.js';

@NewInstance()
export class PostgresTableExistsCompiler implements TableExistsCompiler {
  constructor(protected builder: TableExistsQueryBuilder) {
    if (builder === null) {
      throw new Error('table exists query builder cannot be null');
    }
  }

  public compile(): ICompilerOutput {
    // `Database` on this builder plays the role a schema plays in postgres: one server
    // database holds many schemas, and a connection cannot ask about another database at
    // all. Unqualified checks go against current_schema() — the head of search_path —
    // which is where an unqualified CREATE TABLE would land the table.
    if (this.builder.Database) {
      return {
        bindings: [this.builder.Table, this.builder.Database],
        expression: `SELECT table_name FROM information_schema.tables WHERE table_name = ? AND table_schema = ? LIMIT 1`,
      };
    }

    return {
      bindings: [this.builder.Table],
      expression: `SELECT table_name FROM information_schema.tables WHERE table_name = ? AND table_schema = current_schema() LIMIT 1`,
    };
  }
}

@NewInstance()
export class PostgresSchemaExistsCompiler implements SchemaExistsCompiler {
  constructor(protected builder: SchemaExistsQueryBuilder) {}

  public compile(): ICompilerOutput {
    return {
      bindings: [this.builder.Schema],
      expression: `SELECT 1 AS found FROM pg_catalog.pg_namespace WHERE nspname = ?`,
    };
  }
}

// pg_class.relkind of a table, a partitioned table, a view, a materialized view and a foreign table
const PG_TABLE_KINDS = ['r', 'p', 'v', 'm', 'f'];

@NewInstance()
export class PostgresTablesInCompiler implements TablesInCompiler {
  constructor(protected builder: TablesInQueryBuilder) {}

  public compile(): ICompilerOutput {
    const schema = this.builder.Schema;
    return {
      bindings: schema === undefined ? PG_TABLE_KINDS : [...PG_TABLE_KINDS, schema],
      expression: `SELECT c.relname AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN (${PG_TABLE_KINDS.map(() => '?').join(', ')}) AND n.nspname = ${schema === undefined ? 'current_schema()' : '?'}`,
    };
  }
}

/**
 * LIMIT / OFFSET the postgres way. The shared compiler emits MySQL's
 * `LIMIT 18446744073709551615` for an offset without a limit — a literal larger than
 * BIGINT, which postgres rejects outright. Postgres accepts a bare OFFSET, so the
 * workaround is simply dropped.
 */
@NewInstance()
export class PostgresLimitQueryCompiler extends LimitQueryCompiler {
  protected _builder: LimitBuilder<unknown>;

  constructor(builder: LimitBuilder<unknown>) {
    super();

    if (!builder) {
      throw new Error('builder cannot be null or undefined');
    }

    this._builder = builder;
  }

  public compile(): ICompilerOutput {
    const limits = this._builder.getLimits();
    const bindings = [];
    let stmt = '';

    if ((limits.limit ?? 0) > 0) {
      stmt += ` LIMIT ?`;
      bindings.push(limits.limit);
    }

    if ((limits.offset ?? 0) > 0) {
      stmt += ` OFFSET ?`;
      bindings.push(limits.offset);
    }

    return {
      bindings,
      expression: stmt,
    };
  }
}

/**
 * Upsert, spelled `ON CONFLICT (...) DO UPDATE`. MySQL's `ON DUPLICATE KEY UPDATE` and its
 * `VALUES(col)` reference are both rejected by postgres; the row that failed to insert is
 * reachable as `EXCLUDED` instead, which — like VALUES(col) — applies each conflicting
 * row's own values in a multi row upsert and needs no bindings.
 */
@NewInstance()
export class PostgresOnDuplicateQueryCompiler extends SqlOnDuplicateQueryCompiler {
  constructor(builder: OnDuplicateQueryBuilder) {
    super(builder);
  }

  public compile() {
    if (this._builder.getColumn().length === 0) {
      throw new OrmException(`no unique or primary key columns defined in table ${this._builder.getParent().Table}`);
    }

    const conflictTarget = this._builder
      .getColumn()
      .map((c: string) => this.Quoter.quote(c))
      .join(',');

    const { guard, columns: updates } = this.guardedColumns();
    const q = (c: string) => this.Quoter.quote(c);
    const parent = this._builder.getParent();
    const table = q(parent.TableAlias ?? parent.Table);

    const columns = updates
      .map((c: string | RawQuery): string => {
        if (!_.isString(c)) {
          return c.Query;
        }
        return guard === undefined ? `${q(c)} = EXCLUDED.${q(c)}` : `${q(c)} = CASE WHEN ${table}.${q(guard)} = EXCLUDED.${q(guard)} THEN EXCLUDED.${q(c)} ELSE ${table}.${q(c)} END`;
      })
      .join(',');

    const bindings = _.flatMap(updates, (c: string | RawQuery): any[] => {
      return _.isString(c) ? [] : c.Bindings ?? [];
    });

    const returning = this._builder.getReturning();
    const returningExpression = returning.length === 0 ? '' : ` RETURNING ${returning[0] === '*' ? '*' : returning.map((c: string) => this.Quoter.quote(c)).join(',')}`;
    const action = updates.length === 0 ? 'DO NOTHING' : `DO UPDATE SET ${columns}`;

    return {
      bindings,
      expression: `ON CONFLICT (${conflictTarget}) ${action}${returningExpression}`,
    };
  }
}

@NewInstance()
@Inject(Container)
export class PostgresInsertQueryCompiler extends SqlInsertQueryCompiler {
  constructor(container: IContainer, builder: InsertQueryBuilder) {
    super(container, builder);
  }

  public compile() {
    if (this._builder.Replace) {
      throw new NotSupported(`insert into ${this._builder.Table} with orReplace() is not supported on PostgreSQL, which has no statement that replaces a row: use onDuplicate().update() (InsertBehaviour.InsertOrUpdate)`);
    }

    const into = this.into();
    const columns = this.columns();
    const values = this.values();
    const upsort = this.upsort();
    const ignore = this.ignore();
    const returning = this.returning();

    return {
      bindings: values.bindings.concat(upsort.bindings),
      expression: `${into} ${columns} ${values.data}${ignore} ${upsort.expression}${returning}`.trim(),
    };
  }

  /**
   * An identity column rejects an explicit NULL — postgres wants the DEFAULT keyword where
   * MySQL and SQLite read NULL as "assign the key".
   */
  protected autoIncrementPlaceholder(): string {
    return 'DEFAULT';
  }

  /**
   * `INSERT IGNORE` is MySQL; the postgres spelling of "silently skip the conflicting row"
   * is `ON CONFLICT DO NOTHING`, which comes AFTER the values. Skipped when an upsert
   * clause is present — the ON CONFLICT compiler emits its own conflict handling and two
   * such clauses are invalid SQL.
   */
  protected ignore(): string {
    return this._builder.Ignore && !this._builder.Update ? ' ON CONFLICT DO NOTHING' : '';
  }

  /**
   * RETURNING on a plain INSERT. Skipped when an upsert clause is present — the ON CONFLICT
   * compiler emits its own RETURNING and two would be invalid SQL.
   */
  protected returning() {
    if (this._builder.Update || this._builder.Returning.length === 0) {
      return '';
    }

    const cols = this._builder.Returning[0] === '*' ? ['*'] : this._builder.Returning.map((c: string) => this.Quoter.quote(c));
    return ` RETURNING ${cols.join(',')}`;
  }

  protected into() {
    // no INSERT IGNORE here — see ignore() above
    return `INSERT INTO ${this._container.resolve(TableAliasCompiler).compile(this._builder)}`;
  }
}

/**
 * Column DDL in the postgres dialect. Differences from the shared (MySQL) compiler, each
 * with the postgres answer:
 *
 * - AUTO_INCREMENT does not exist: an integer-family column renders as
 *   `GENERATED BY DEFAULT AS IDENTITY` ( BY DEFAULT, not ALWAYS, because the ORM's batch
 *   insert path may supply an explicit key for some rows of a batch ).
 * - ENUM and SET are not inline types: both render as TEXT, an enum additionally carrying
 *   a CHECK constraint over its members. SET stays plain TEXT because the shared
 *   SqlSetConverter stores a comma-joined string and the LIKE-based InSet statement reads
 *   it back.
 * - UNSIGNED, CHARACTER SET and inline COMMENT have no postgres spelling and are dropped;
 *   COLLATE is kept ( postgres collations are identifiers, so it is quoted ).
 * - MySQL type names map to their postgres equivalents ( DATETIME → TIMESTAMPTZ(3),
 *   DOUBLE → DOUBLE PRECISION, BLOB → BYTEA, JSON → JSONB ).
 * - BOOLEAN takes no integer default: a numeric default on a boolean column ( MySQL's
 *   0/1 ) renders as FALSE/TRUE.
 */
@NewInstance()
export class PostgresColumnQueryCompiler extends SqlColumnQueryCompiler {
  public compile(): ICompilerOutput {
    const _stmt: string[] = [];

    _stmt.push(this.Quoter.quote(this.builder.Name));
    _stmt.push(this.typeExpression());

    if (this.builder.AutoIncrement) {
      if (!['int', 'smallint', 'tinyint', 'mediumint', 'bigint'].includes(this.builder.Type)) {
        throw new OrmException(`postgres cannot auto-increment column ${this.builder.Name}: identity requires an integer type, got ${this.builder.Type}`);
      }
      _stmt.push('GENERATED BY DEFAULT AS IDENTITY');
    }

    const collation = this.builder.Collation || (this.builder.Exact ? 'C' : '');
    if (collation) {
      _stmt.push(`COLLATE ${this.Quoter.quote(collation)}`);
    }
    if (this.builder.NotNull) {
      _stmt.push('NOT NULL');
    }
    if (this.builder.Default) {
      _stmt.push(this._defaultCompiler());
    }
    if (this.builder.Type === 'enum') {
      const members = (this.builder.Args[0] as string[]).map((a) => `'${escapeStringLiteral(a)}'`).join(',');
      _stmt.push(`CHECK (${this.Quoter.quote(this.builder.Name)} IN (${members}))`);
    }
    if (this.builder.Unique) {
      _stmt.push('UNIQUE');
    }

    return {
      bindings: [],
      expression: _stmt.filter((x) => !_.isEmpty(x)).join(' '),
    };
  }

  /**
   * The `DEFAULT ...` fragment of the column body, or '' when none is set — public because
   * the ALTER COLUMN compiler rebuilds it into `ALTER COLUMN x SET DEFAULT ...`.
   */
  public defaultExpression(): string {
    return this._defaultCompiler();
  }

  protected _defaultCompiler(): string {
    if (this.builder.Type === 'boolean' && _.isNumber(this.builder.Default?.Value)) {
      return `DEFAULT ${this.builder.Default.Value ? 'TRUE' : 'FALSE'}`;
    }

    return super._defaultCompiler();
  }

  /**
   * The bare type, without constraints — public because the ALTER COLUMN compiler needs
   * exactly this piece for `ALTER COLUMN x TYPE t`.
   */
  public typeExpression(): string {
    switch (this.builder.Type) {
      case 'string':
        return `VARCHAR(${this.builder.Args[0] ? this.builder.Args[0] : 255})`;
      case 'text':
      case 'tinytext':
      case 'mediumtext':
      case 'longtext':
      case 'set':
      case 'enum':
        return 'TEXT';
      case 'boolean':
        return 'BOOLEAN';
      case 'float':
        return 'REAL';
      case 'double':
        return 'DOUBLE PRECISION';
      case 'decimal': {
        const precision = this.builder.Args[0] ? this.builder.Args[0] : 8;
        const scale = this.builder.Args[1] ? this.builder.Args[1] : 2;
        return `NUMERIC(${precision},${scale})`;
      }
      case 'tinyint':
      case 'smallint':
        return 'SMALLINT';
      case 'int':
      case 'mediumint':
        return 'INTEGER';
      case 'bigint':
        return 'BIGINT';
      case 'binary':
      case 'tinyblob':
      case 'mediumblob':
      case 'longblob':
        return 'BYTEA';
      case 'bit':
        return 'BIT';
      case 'date':
        return 'DATE';
      case 'time':
        return 'TIME';
      case 'dateTime':
      case 'timestamp':
        // precision 3 because JS dates carry milliseconds
        return 'TIMESTAMPTZ(3)';
      case 'json':
        return 'JSONB';
      default:
        throw new OrmException(`type ${this.builder.Type} is not supported by the postgres driver`);
    }
  }
}

/**
 * ALTER COLUMN, postgres style.
 *
 * MySQL's MODIFY restates the whole column in one clause; postgres alters each attribute
 * with its own action, and — matching MODIFY's semantics, where any omitted attribute is
 * dropped — an absent NOT NULL / DEFAULT drops the constraint rather than leaving it.
 * The actions are comma-joined, so the parent compiler's `ALTER TABLE t ` prefix yields
 * one valid multi-action statement.
 */
@NewInstance()
@Inject(Container)
export class PostgresAlterColumnQueryCompiler extends SqlAlterColumnQueryCompiler {
  @Logger('ORM')
  protected Log: Log;

  protected _columnDefinition(): ICompilerOutput {
    return this.container.resolve<ColumnQueryCompiler>(ColumnQueryCompiler, [this.builder]).compile();
  }

  protected _add(definition: string): string | null {
    if (this.builder.AfterColumn) {
      // AFTER is MySQL-only; postgres appends columns at the end and offers no placement
      this.Log.warn({ column: this.builder.Name, afterColumn: this.builder.AfterColumn }, 'postgres cannot place column ${column} AFTER ${afterColumn} - the column is appended at the end of the table');
    }

    return `ADD COLUMN ${definition}`;
  }

  protected _modify(_definition: string): string | null {
    const column = this.Quoter.quote(this.builder.Name);
    const compiler = this.container.resolve<ColumnQueryCompiler>(ColumnQueryCompiler, [this.builder]) as PostgresColumnQueryCompiler;

    // Without USING, postgres refuses a type it has no implicit cast to, e.g. text to jsonb.
    const actions = [`ALTER COLUMN ${column} TYPE ${compiler.typeExpression()} USING ${column}::${compiler.typeExpression()}`];

    actions.push(this.builder.NotNull ? `ALTER COLUMN ${column} SET NOT NULL` : `ALTER COLUMN ${column} DROP NOT NULL`);

    const defaultExpression = compiler.defaultExpression();
    actions.push(defaultExpression ? `ALTER COLUMN ${column} SET ${defaultExpression}` : `ALTER COLUMN ${column} DROP DEFAULT`);

    return actions.join(', ');
  }
}

/**
 * Postgres spells database DDL its own way: encoding is `ENCODING`, not CHARACTER SET,
 * and CREATE DATABASE has no IF NOT EXISTS at all — existence has to be checked by the
 * caller, so the flag is refused rather than silently dropped.
 */
@NewInstance()
@Inject(Container)
export class PostgresCreateDatabaseQueryCompiler extends CreateDatabaseCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  constructor(protected container: Container, protected builder: CreateDatabaseQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    if (this.builder.Exists) {
      throw new NotSupported('postgres does not support CREATE DATABASE IF NOT EXISTS - check pg_database yourself before creating');
    }

    const encoding = this.builder.Charset ? ` ENCODING '${assertCharsetName(this.builder.Charset, 'encoding')}'` : '';
    const collation = this.builder.Collation ? ` LC_COLLATE '${escapeStringLiteral(this.builder.Collation)}'` : '';

    return {
      bindings: [],
      expression: `CREATE DATABASE ${this.Quoter.quote(this.builder.Name)}${encoding}${collation}`,
    };
  }
}

// No PostgresDropDatabaseQueryCompiler: `DROP DATABASE IF EXISTS "x"` is exactly what the
// shared SqlDropDatabaseQueryCompiler emits once this driver's quoter is injected, so the
// driver claims the shared compiler instead of duplicating it.

/**
 * `CURRENT_DATE()` — with the parentheses the shared builder emits — is a syntax error in
 * postgres: both CURRENT_DATE and CURRENT_TIMESTAMP are niladic keywords there.
 */
@NewInstance()
export class PostgresDefaultValueBuilder<T> extends SqlDefaultValueBuilder<T> {
  public date(): T {
    this.Query = RawQuery.create('CURRENT_DATE');
    return this.Owner;
  }

  public dateTime(): T {
    this.Query = RawQuery.create(POSTGRES_NOW_SQL);
    return this.Owner;
  }
}

/**
 * Table references carry NO database prefix in postgres. The shared `SqlTableAliasCompiler`
 * prepends `builder.Database.` — MySQL semantics, where a connection may address sibling
 * databases and "database" and "schema" are the same thing. A postgres connection is bound to
 * one database for its lifetime, and the same prefix position names a SCHEMA — so qualifying
 * with the database name produced `"galaxy"."table"` lookups that resolved to a schema that
 * does not exist, while the tables sat in `public` (wherever an unqualified CREATE TABLE lands,
 * per search_path). Unqualified references are exactly right here; if schema support is ever
 * modelled, it enters through a dedicated option, not through `Database`.
 *
 * Any other name is refused: dropped, it sent the statement to the search_path table of the
 * same name, so a caller who named another schema read or wrote this one.
 */
@NewInstance()
export class PostgresTableAliasCompiler implements TableAliasCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public compile(builder: Parameters<TableAliasCompiler['compile']>[0], tbl?: string) {
    if (builder.Database && builder.Database !== builder.Driver?.Options.Database) {
      throw new NotSupported(
        `postgres: .database('${builder.Database}') on ${String(tbl ?? builder.Table)} names another database or a schema, which a PostgreSQL statement does not qualify: it would run on the table of the connection's search_path. Choose the schema with the connection's Options.Schema (or SET search_path)`,
      );
    }

    let table = this.Quoter.quote(tbl ? tbl : builder.Table);

    if (builder.TableAlias) {
      table += ` as ${this.Quoter.quote(builder.TableAlias)}`;
    }

    return table;
  }
}

@NewInstance()
@Inject(Container)
export class PostgresCreateViewCompiler extends SqlCreateViewQueryCompiler {
  protected Engine = 'postgres';

  constructor(container: Container, builder: CreateViewQueryBuilder) {
    super(container, builder);
  }

  protected _replace(): string {
    return this.builder.Replace ? 'OR REPLACE' : '';
  }

  protected _temporary(): string {
    return this.builder.Temporary ? 'TEMPORARY' : '';
  }

  protected _prefixOptions(): string {
    return this.builder.Algorithm ? this.unsupported('ALGORITHM') : '';
  }

  // security_invoker exists since PostgreSQL 15
  protected _withOptions(): string {
    return this.builder.Security ? `WITH (security_invoker = ${this.builder.Security === 'INVOKER'})` : '';
  }

  protected _checkOption(): string {
    return this.checkOptionSql();
  }
}

@NewInstance()
@Inject(Container)
export class PostgresCreatePolicyCompiler extends CreatePolicyCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  @Autoinject(LiteralQuoter)
  public Literals: LiteralQuoter;

  constructor(protected container: IContainer, protected builder: CreatePolicyQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    const b = this.builder;
    const table = this.container.resolve(TableAliasCompiler).compile(b);
    const parts = [`CREATE POLICY ${this.Quoter.quote(b.Name)} ON ${table}${b.Kind === undefined ? '' : ` AS ${b.Kind}`} FOR ${b.Command}`];

    if (b.Roles.length > 0) {
      parts.push(`TO ${b.Roles.map((r) => this.Quoter.quote(r)).join(', ')}`);
    }

    // Stored in the catalog: no query middleware sees these sub-selects, as for a view body.
    const using = asExecutionBuild(() => this.container.resolve(SqlWhereCompiler).where(b), false);
    if (using.expression) {
      parts.push(`USING (${inlineBindings(using.expression, using.bindings, this.Literals)})`);
    } else if (b.Command !== 'INSERT') {
      // The engine skips a policy without an expression: a restrictive one would restrict nothing, a permissive one grant nothing.
      throw new InvalidArgument(`policy ${b.Name} on ${b.Table}: its conditions compile to nothing, so the FOR ${b.Command} policy would have no USING clause and restrict or grant nothing`);
    }

    // UPDATE and ALL fall back to USING as their check; INSERT has no USING to fall back to.
    if (b.Kind === 'RESTRICTIVE' && b.Command === 'INSERT' && b.Check === undefined) {
      throw new InvalidArgument(`policy ${b.Name} on ${b.Table}: a RESTRICTIVE FOR INSERT policy with no WITH CHECK clause restricts nothing; call withCheck()`);
    }

    if (typeof b.Check === 'boolean') {
      parts.push(`WITH CHECK (${b.Check ? 'true' : 'false'})`);
    } else if (b.Check !== undefined) {
      const check = b.Check;
      const out = asExecutionBuild(() => this.container.resolve(SqlWhereCompiler).where(check), false);
      if (!out.expression) {
        throw new InvalidArgument(`policy ${b.Name} on ${b.Table}: its WITH CHECK conditions compile to nothing`);
      }
      parts.push(`WITH CHECK (${inlineBindings(out.expression, out.bindings, this.Literals)})`);
    }

    return { expression: parts.join(' '), bindings: [] };
  }
}

@NewInstance()
@Inject(Container)
export class PostgresDropPolicyCompiler extends DropPolicyCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  constructor(protected container: IContainer, protected builder: DropPolicyQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    const b = this.builder;
    return { expression: `DROP POLICY ${b.Exists ? 'IF EXISTS ' : ''}${this.Quoter.quote(b.Name)} ON ${this.container.resolve(TableAliasCompiler).compile(b)}`, bindings: [] };
  }
}

@NewInstance()
@Inject(Container)
export class PostgresRowSecurityCompiler extends RowSecurityCompiler {
  @Autoinject(LiteralQuoter)
  public Literals: LiteralQuoter;

  constructor(protected container: IContainer, protected builder: RowSecurityQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    const b = this.builder;
    const table = this.container.resolve(TableAliasCompiler).compile(b);
    const switches = [b.Enabled === true ? 'ENABLE' : undefined, b.Forced === undefined ? undefined : b.Forced ? 'FORCE' : 'NO FORCE', b.Enabled === false ? 'DISABLE' : undefined].filter((s) => s !== undefined);
    const alter = `ALTER TABLE ${table} ${switches.map((s) => `${s} ROW LEVEL SECURITY`).join(', ')}`;
    if (!b.OnlyWithoutPolicies) return { expression: alter, bindings: [] };

    const policies = policiesExist(table);
    const body = `BEGIN IF NOT ${inlineBindings(policies.sql, policies.bindings, this.Literals)} THEN ${alter}; END IF; END`;
    // A quoted table name may hold '$$', which would end a plain dollar quote.
    let tag = '$$';
    for (let n = 0; body.includes(tag); n++) tag = `$do${n}$`;
    return { expression: `DO ${tag} ${body} ${tag}`, bindings: [] };
  }
}

// Index names are schema-wide, so DROP INDEX names no table.
@NewInstance()
export class PostgresIndexQueryCompiler extends SqlIndexQueryCompiler {
  protected _drop(): string {
    return `DROP INDEX ${this.Quoter.quote(this._builder.Name)}`;
  }

  protected _nullsNotDistinct(): string {
    return this._builder.NullsNotDistinct && this._builder.Unique ? ' NULLS NOT DISTINCT' : '';
  }
}

/** `set_config(name, value, true)`: the value lasts until the transaction ends. */
@NewInstance()
export class PostgresSessionSettingsCompiler extends SessionSettingsQueryCompiler {
  constructor(protected builder: SessionSettingsQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    const settings = Object.entries(this.builder.Settings);
    return {
      expression: `SELECT ${settings.map(() => 'set_config(?, ?, true)').join(', ')}`,
      bindings: settings.flat(),
    };
  }
}

/** The shared compiler writes MySQL `CREATE TABLE ... LIKE`; postgres spells it `LIKE ... INCLUDING ALL` inside the column list, which no compiler here writes yet. */
@NewInstance()
export class PostgresTableCloneQueryCompiler extends TableCloneQueryCompiler {
  constructor(protected builder: CloneTableQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput[] {
    throw new MethodNotImplemented('table clone is not supported on postgres');
  }
}
