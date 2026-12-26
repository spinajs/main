import { Autoinject, Container, IContainer, Inject, NewInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { ColumnMethods, IdentifierQuoter, IDriverOptions, InSetStatement, IQueryStatement, IQueryStatementResult, LIKE_ESCAPE_CHARACTER, OrmDriver, SET_DELIMITER } from '@spinajs/orm';
import { _columnWrap, SqlColumnMethodStatement, SqlDateTimeWrapper, SqlDateWrapper, SqlInStatement, SqlJoinStatement, SqlLiteralQuoter, SqlStartsWithStatement, SqlTextWrapper, SqlWhereStatement } from '@spinajs/orm-sql';

/**
 * Membership test against a delimited `@Set()` column, MSSQL dialect.
 *
 * `CHARINDEX` over the column padded with delimiters on both sides — a value is a
 * member exactly when `,value,` occurs inside `,col,`. MSSQL concatenates with `+`,
 * not `||`, which is one of the reasons there is no single portable spelling of this
 * query and every driver registers its own.
 *
 * `ISNULL` keeps a NULL column out of the result instead of propagating NULL.
 */
@NewInstance()
export class MsSqlInSetStatement extends InSetStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public build(): IQueryStatementResult {
    const column = _columnWrap(this.Quoter, this._column, this._tableAlias, this.IsAggregate);
    const bindings: string[] = [];

    const expressions = this.values().map((value) => {
      bindings.push(`${SET_DELIMITER}${value}${SET_DELIMITER}`);
      return `(CHARINDEX(?, '${SET_DELIMITER}' + ISNULL(${column}, '') + '${SET_DELIMITER}') > 0)`;
    });

    return {
      Bindings: bindings,
      Statements: [this.combine(expressions)],
    };
  }

  public clone(): IQueryStatement {
    const clone = new MsSqlInSetStatement(this._column, this._val, this._not, this._tableAlias!, this._model);
    // a hand-constructed clone never goes through the container, so the injected
    // quoter has to be carried over explicitly
    clone.Quoter = this.Quoter;

    return clone;
  }
}

/**
 * Bracket quoting — SQL Server's rule, escaping an embedded `]` by doubling it.
 *
 * This driver used to import the shared BACKTICK helper and emit `` `table` ``, which
 * SQL Server does not accept, in every statement its own compilers did not replace.
 * Quoting is a service now, so registering this is all it takes.
 */
@NewInstance()
export class BracketIdentifierQuoter extends IdentifierQuoter {
  public quote(name: string): string {
    return msSqlEscapeIdentifier(name);
  }
}

/** Brackets, with an embedded `]` doubled. */
export function msSqlEscapeIdentifier(name: string): string {
  return '[' + String(name).replace(/]/g, ']]') + ']';
}

/**
 * The quoted name of `catalog` when it is another database than the connection's own `database`, undefined when it is
 * none or the connection's own: the catalog views of the own database are read unqualified.
 */
export function otherCatalog(catalog: string | undefined, database: string | undefined): string | undefined {
  if (!catalog || catalog === database) return undefined;
  if (catalog.includes('`')) {
    throw new InvalidArgument(`mssql driver strips backticks from every statement, database ${catalog} cannot be read`);
  }

  return msSqlEscapeIdentifier(catalog);
}

/** The connection's `Options.Schema`, the schema its queries name a table in; undefined without one (also an empty one). */
export function connectionSchema(options: IDriverOptions): string | undefined {
  const extra: unknown = options.Options;
  const schema = typeof extra === 'object' && extra !== null && 'Schema' in extra ? extra.Schema : undefined;
  return typeof schema === 'string' && schema !== '' ? schema : undefined;
}

/** The `INFORMATION_SCHEMA` filter on the connection's `Options.Schema`; none without one. */
export function schemaPredicate(options: IDriverOptions): { sql: string; bindings: string[] } {
  const schema = connectionSchema(options);
  return schema ? { sql: ' AND TABLE_SCHEMA=?', bindings: [schema] } : { sql: '', bindings: [] };
}

/**
 * `[database].[schema].[table]`. A database without a schema (also an empty one) names dbo: SQL Server reads
 * `[database].[table]` as schema `database`, and dbo is the schema tableIndexes() and tableForeignKeys() read by default.
 */
export function msSqlTableName(quoter: IdentifierQuoter, table: string, database: string | undefined, schema: string | undefined): string {
  const tableSchema = schema || (database ? 'dbo' : undefined);
  return [database, tableSchema, table]
    .filter((part): part is string => !!part)
    .map((part) => quoter.quote(part))
    .join('.');
}

/** A joined table takes the same name as the table of the query. */
@NewInstance()
export class MsSqlJoinStatement extends SqlJoinStatement {
  protected qualifiedTable(driver: OrmDriver, table: string): string {
    return msSqlTableName(this.Quoter, table, driver.Options.Database, connectionSchema(driver.Options));
  }
}

@NewInstance()
@Inject(Container)
export class MsSqlLiteralQuoter extends SqlLiteralQuoter {
  constructor(container: IContainer) {
    super(container);
  }

  // N'' keeps non-latin text intact whatever the database collation is
  protected quoteString(value: string): string {
    // executeOnDb strips every backtick from every statement, so one in an inlined literal
    // would silently vanish rather than reach the server.
    if (value.includes('`')) {
      throw new InvalidArgument('mssql driver strips backticks from every statement, a value containing one cannot be written as a literal');
    }

    return `N'${value.replace(/'/g, "''")}'`;
  }
}

/**
 * A long list is bound as one JSON array and read with OPENJSON (compatibility level 130+). The
 * threshold is lower than elsewhere so that two lists and the rest of the query stay under
 * SQL Server's 2100 parameters.
 */
@NewInstance()
export class MsSqlInStatement extends SqlInStatement {
  protected listThreshold = 200;

  protected listExpression(column: string): string {
    return `${column} ${this._not ? 'NOT IN' : 'IN'} (SELECT ${this.Quoter.quote('value')} FROM OPENJSON(?))`;
  }
}

/** T-SQL's LIKE also reads `[` as the start of a character class. */
@NewInstance()
export class MsSqlStartsWithStatement extends SqlStartsWithStatement {
  protected pattern(): string {
    return super.pattern().replace(/\[/g, `${LIKE_ESCAPE_CHARACTER}[`);
  }
}

/** T-SQL's LIKE also reads `[` as the start of a character class. */
@NewInstance()
export class MsSqlWhereStatement extends SqlWhereStatement {
  protected escapeLike(text: string): string {
    return super.escapeLike(text).replace(/\[/g, `${LIKE_ESCAPE_CHARACTER}[`);
  }
}

/** AVG of an integer column is an integer in T-SQL. Unlike a cast, `* 1.0` keeps decimal and float columns in their own type. */
@NewInstance()
export class MsSqlColumnMethodStatement extends SqlColumnMethodStatement {
  protected argument(column: string): string {
    return this._method === ColumnMethods.AVG ? `${column} * 1.0` : column;
  }
}

/** NVARCHAR keeps non-latin ids intact; 4000 is the longest NVARCHAR that is not MAX. */
@NewInstance()
export class MsSqlTextWrapper extends SqlTextWrapper {
  protected textType(): string {
    return 'NVARCHAR(4000)';
  }
}

/** The instant type of the dialect: a DATETIME2 column has no offset and is read as UTC, as the driver reads it. */
@NewInstance()
export class MsSqlDateTimeWrapper extends SqlDateTimeWrapper {
  public wrap(): string {
    return `CAST(${_columnWrap(this.Quoter, this._value as string, this._tableAlias)} AS DATETIMEOFFSET)`;
  }
}

/** The UTC date, as on the other dialects: a cast to DATE alone takes the day in the offset the value was stored with. */
@NewInstance()
export class MsSqlDateWrapper extends SqlDateWrapper {
  public wrap(): string {
    return `CAST(SWITCHOFFSET(CAST(${_columnWrap(this.Quoter, this._value as string, this._tableAlias)} AS DATETIMEOFFSET), '+00:00') AS DATE)`;
  }
}

/** A column of the first row of a result set. */
export const firstRowValue = (set: unknown, column: string): unknown => {
  const row: unknown = Array.isArray(set) ? set[0] : undefined;
  return typeof row === 'object' && row !== null ? Reflect.get(row, column) : undefined;
};
