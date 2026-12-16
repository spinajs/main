import { Autoinject, Container, IContainer, Inject, NewInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { IdentifierQuoter, NowExpression, OrmDriver, SessionSettingStatement, Wrap, qualifierOf, PolicyExistsStatement, RoleMembershipStatement } from '@spinajs/orm';
import type { IQueryStatement, IQueryStatementResult, QueryBuilder, SelectQueryBuilder, WhereBuilder, WrapStatement } from '@spinajs/orm';
import { _columnWrap, SqlDateTimeWrapper, SqlInStatement, SqlJoinStatement, SqlLiteralQuoter } from '@spinajs/orm-sql';
import { DateTime } from 'luxon';
import pg from 'pg';
import { policiesExist } from './catalog.js';
import { hasSearchPathList, searchPathOf } from './search-path.js';

/**
 * PostgreSQL quotes identifiers with the ANSI double quote and escapes an embedded `"` by
 * doubling it. The shared `orm-sql` helper emits backticks, which PostgreSQL reads as an
 * operator error, so the driver carries its own escaper for its internal SQL ( savepoint
 * names, schema probes ) the same way MSSQL does.
 */
export function pgEscapeIdentifier(name: string): string {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

/** The value of `SET search_path TO`: every schema quoted as an identifier. */
export function searchPathSql(path: readonly string[]): string {
  return path.map(pgEscapeIdentifier).join(', ');
}

/**
 * The ANSI double quote — PostgreSQL's identifier quoting. Registered by the postgres
 * driver as its {@link IdentifierQuoter}, never inherited: MySQL rejects `"` as an
 * identifier quote unless ANSI_QUOTES is on, so nothing here is portable either way.
 */
@NewInstance()
export class DoubleQuoteIdentifierQuoter extends IdentifierQuoter {
  public quote(name: string): string {
    return pgEscapeIdentifier(name);
  }
}

@NewInstance()
@Inject(Container)
export class PostgresLiteralQuoter extends SqlLiteralQuoter {
  constructor(container: IContainer) {
    super(container);
  }

  /**
   * An array becomes an untyped array literal (`'{"a","b"}'`), not `ARRAY['a', 'b']`: postgres
   * takes its element type from the column, as for a bound array, where `ARRAY[...]` is text[].
   */
  public quote(value: unknown): string {
    if (Array.isArray(value)) {
      return this.quoteString(`{${value.map((v) => this.arrayElement(v)).join(',')}}`);
    }

    return super.quote(value);
  }

  protected quoteString(value: string): string {
    return pg.escapeLiteral(value);
  }

  protected quoteBoolean(value: boolean): string {
    return value ? 'TRUE' : 'FALSE';
  }

  /** Every element double-quoted, so its text goes to the element type's input as it is. */
  protected arrayElement(value: unknown): string {
    if (value === null || value === undefined) {
      return 'NULL';
    }

    if (typeof value === 'object' && !(value instanceof Date) && !DateTime.isDateTime(value)) {
      const kind = Array.isArray(value) ? 'a nested array' : `a value of type ${value.constructor?.name ?? 'object'}`;
      throw new InvalidArgument(`cannot write ${kind} as an element of an SQL array literal`);
    }

    return `"${this.elementText(value).replace(/["\\]/g, '\\$&')}"`;
  }

  private elementText(value: unknown): string {
    if (typeof value === 'string') {
      return value;
    }

    if (value instanceof Date || DateTime.isDateTime(value)) {
      return this.dateText(value);
    }

    // numbers, bigints and booleans have unquoted scalar literals, which are also their array element text
    return super.quote(value);
  }
}

/** A long list is bound as one array parameter; postgres infers the element type from the column. */
@NewInstance()
export class PostgresInStatement extends SqlInStatement {
  protected listExpression(column: string): string {
    return this._not ? `${column} <> ALL(?)` : `${column} = ANY(?)`;
  }

  protected listBinding(values: unknown[]): unknown {
    return values;
  }
}

/** The start of the current transaction, as for a column default. */
export class PostgresNowExpression extends NowExpression {
  public sql(): string {
    return 'CURRENT_TIMESTAMP';
  }
}

/**
 * A connection cannot reach another database, so the shared `"<database>"."<table>"`
 * spelling would be read as a schema named like the database. Joined tables are
 * qualified with the configured schema instead, or left bare to follow search_path.
 */
@NewInstance()
export class PostgresJoinStatement extends SqlJoinStatement {
  protected tableQualifier(driver: OrmDriver, executing?: OrmDriver): string | undefined {
    const own = searchPathOf(driver.Options);
    if (own === undefined || hasSearchPathList(driver.Options)) {
      return undefined;
    }

    // a statement that runs on a connection whose path lists this schema finds the table through the path, and a
    // table of the same name in a schema ahead of it wins
    const path = executing !== undefined && hasSearchPathList(executing.Options) ? searchPathOf(executing.Options) : undefined;
    return path?.includes(own[0]) ? undefined : own[0];
  }
}

/** PostgreSQL has no `DATETIME()` function; a cast to TIMESTAMP is its spelling. */
@NewInstance()
export class PostgresDateTimeWrapper extends SqlDateTimeWrapper {
  public wrap(): string {
    const column = this._tableAlias ? `${this.Quoter.quote(this._tableAlias)}.${this.Quoter.quote(this._value as string)}` : this.Quoter.quote(this._value as string);
    return `CAST(${column} AS TIMESTAMP)`;
  }
}

const jsonArraySetting = (name: string): string => `COALESCE(NULLIF(current_setting('${name}', true), ''), '[]')::jsonb`;

/** Reads the setting with current_setting(name, true): an unset one is NULL, an empty or unset list matches no row. */
@NewInstance()
export class PostgresSessionSettingStatement extends SessionSettingStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public build(): IQueryStatementResult {
    const match = this.Match;

    if (match.kind === 'equals') {
      return { Bindings: [match.value], Statements: [`current_setting('${this.Setting}', true) = ?`] };
    }

    if (match.kind === 'list') {
      return { Bindings: [], Statements: [`${this.column(match.column)} IN (SELECT jsonb_array_elements_text(${jsonArraySetting(this.Setting)}))`] };
    }

    if (match.kind === 'column') {
      return { Bindings: [], Statements: [`${this.column(match.column)} = NULLIF(current_setting('${this.Setting}', true), '')`] };
    }

    const names = Object.keys(match.fields);
    const filters = Object.keys(match.where);
    const left = names.map((n) => this.column(match.fields[n]));
    const where = filters.length === 0 ? '' : ` WHERE ${filters.map((n) => `e->>'${n}' = ?`).join(' AND ')}`;

    return {
      Bindings: filters.map((n) => match.where[n]),
      Statements: [`${left.length === 1 ? left[0] : `(${left.join(', ')})`} IN (SELECT ${names.map((n) => `e->>'${n}'`).join(', ')} FROM jsonb_array_elements(${jsonArraySetting(this.Setting)}) AS e${where})`],
    };
  }

  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(parent?: T): IQueryStatement {
    const copy = new PostgresSessionSettingStatement(this.Setting, this.Match, (parent ?? this._builder) as WhereBuilder<any>);
    copy.Quoter = this.Quoter;
    return copy;
  }

  private column(column: string | Wrap): string {
    const qualifier = qualifierOf(this._builder);
    return column instanceof Wrap ? this._builder.Container.resolve<WrapStatement>(column.Wrapper, [column.Column, qualifier]).wrap() : _columnWrap(this.Quoter, column, qualifier);
  }
}

@NewInstance()
export class PostgresRoleMembershipStatement extends RoleMembershipStatement {
  public build(): IQueryStatementResult {
    return { Bindings: [this.Role], Statements: [`pg_has_role(?, 'MEMBER')`] };
  }

  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(parent?: T): IQueryStatement {
    return new PostgresRoleMembershipStatement(this.Role, (parent ?? this._builder) as WhereBuilder<any>);
  }
}

@NewInstance()
export class PostgresPolicyExistsStatement extends PolicyExistsStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public build(): IQueryStatementResult {
    const read = policiesExist(this.Quoter.quote(this.Table), this.Filter);
    return { Bindings: read.bindings, Statements: [read.sql] };
  }

  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(parent?: T): IQueryStatement {
    const copy = new PostgresPolicyExistsStatement(this.Table, this.Filter, (parent ?? this._builder) as WhereBuilder<any>);
    copy.Quoter = this.Quoter;
    return copy;
  }
}
