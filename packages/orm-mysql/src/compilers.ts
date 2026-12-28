import { Autoinject, Container, IContainer, Inject, NewInstance } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { ColumnType, CreateViewQueryBuilder, TableExistsCompiler, TableExistsQueryBuilder, SchemaExistsCompiler, SchemaExistsQueryBuilder, TablesInCompiler, TablesInQueryBuilder, ICompilerOutput, InsertQueryBuilder, IWithRecursiveBuilder, LiteralQuoter, TableAliasCompiler } from '@spinajs/orm';
import { SqlColumnQueryCompiler, SqlCreateViewQueryCompiler, SqlInsertQueryCompiler, SqlSelectQueryCompiler } from '@spinajs/orm-sql';

@NewInstance()
export class MySqlTableExistsCompiler implements TableExistsCompiler {
  constructor(protected builder: TableExistsQueryBuilder) {
    if (builder === null) {
      throw new Error('table exists query builder cannot be null');
    }
  }

  public compile(): ICompilerOutput {
    if (this.builder.Database) {
      return {
        bindings: [this.builder.Database, this.builder.Table],
        expression: `SELECT * FROM information_schema.tables WHERE table_schema = ? AND table_name = ? LIMIT 1;`,
      };
    }

    // Unqualified means "this connection's own database", not "anywhere on the server".
    // information_schema.tables spans every database, so without the DATABASE() filter a
    // probe for a common name (orm_migrations) matched a table belonging to some other
    // database and reported it present here - so createTableIfAbsent skipped the CREATE and
    // the table was never made. Postgres's compiler already scopes the same way with
    // current_schema(); this keeps the two drivers meaning one thing by "no argument".
    return {
      bindings: [this.builder.Table],
      expression: `SELECT * FROM information_schema.tables WHERE table_name = ? AND table_schema = DATABASE() LIMIT 1;`,
    };
  }
}

@NewInstance()
export class MySqlSchemaExistsCompiler implements SchemaExistsCompiler {
  constructor(protected builder: SchemaExistsQueryBuilder) {}

  public compile(): ICompilerOutput {
    return {
      bindings: [this.builder.Schema],
      expression: `SELECT 1 AS found FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?`,
    };
  }
}

// MariaDB lists its sequences in information_schema.TABLES too
const MYSQL_TABLE_TYPES = ['BASE TABLE', 'VIEW', 'SYSTEM VIEW'];

@NewInstance()
export class MySqlTablesInCompiler implements TablesInCompiler {
  constructor(protected builder: TablesInQueryBuilder) {}

  public compile(): ICompilerOutput {
    const schema = this.builder.Schema;
    return {
      bindings: schema === undefined ? MYSQL_TABLE_TYPES : [...MYSQL_TABLE_TYPES, schema],
      expression: `SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_TYPE IN (${MYSQL_TABLE_TYPES.map(() => '?').join(', ')}) AND TABLE_SCHEMA = ${schema === undefined ? 'DATABASE()' : '?'}`,
    };
  }
}

@NewInstance()
@Inject(Container)
export class MySqlCreateViewCompiler extends SqlCreateViewQueryCompiler {
  protected Engine = 'mysql';

  constructor(container: Container, builder: CreateViewQueryBuilder) {
    super(container, builder);
  }

  protected _replace(): string {
    return this.builder.Replace ? 'OR REPLACE' : '';
  }

  protected _prefixOptions(): string {
    const options: string[] = [];

    if (this.builder.Algorithm) {
      options.push(`ALGORITHM=${this.builder.Algorithm}`);
    }

    if (this.builder.Security) {
      options.push(`SQL SECURITY ${this.builder.Security}`);
    }

    return options.join(' ');
  }

  protected _checkOption(): string {
    return this.checkOptionSql();
  }
}

@NewInstance()
export class MySqlSelectQueryCompiler extends SqlSelectQueryCompiler {
  public recursive(builder: IWithRecursiveBuilder): ICompilerOutput {
    if (this._builder.IsDistinct) {
      throw new NotSupported(`distinct() is not supported on a recursive CTE query of ${this._builder.Table} on MySQL, which forbids DISTINCT in the recursive member: remove duplicate rows in code`);
    }

    return super.recursive(builder);
  }
}

/** MySQL spells an insert-or-replace as its own statement, not as a modifier of INSERT. */
@NewInstance()
@Inject(Container)
export class MySqlInsertQueryCompiler extends SqlInsertQueryCompiler {
  constructor(container: IContainer, builder: InsertQueryBuilder) {
    super(container, builder);
  }

  protected into() {
    const table = this._container.resolve(TableAliasCompiler).compile(this._builder);

    if (this._builder.Replace) {
      return `REPLACE INTO ${table}`;
    }

    return `INSERT${this._builder.Ignore ? ' IGNORE' : ''} INTO ${table}`;
  }

  // MySQL has no DEFAULT VALUES; an empty column list and an empty row ask for the same.
  protected keyOnlyColumns(): string {
    return '()';
  }

  protected keyOnlyValues(): string {
    return 'VALUES ()';
  }
}

/**
 * MySQL 5.7 defaults to explicit_defaults_for_timestamp=OFF: there a TIMESTAMP column without the NULL attribute is NOT NULL,
 * and after the first one DEFAULT '0000-00-00 00:00:00', which strict mode refuses. Naming NULL keeps a nullable TIMESTAMP
 * nullable under either setting, as MySQL 8 has it.
 */
@NewInstance()
export class MySqlColumnQueryCompiler extends SqlColumnQueryCompiler {
  @Autoinject(LiteralQuoter)
  public Literals: LiteralQuoter;

  // enum members can be numbers, which the quoter would leave unquoted
  protected stringLiteral(value: string): string {
    return this.Literals.quote(String(value));
  }

  protected explicitNull(): string {
    return this.builder.Type === ColumnType.TIMESTAMP ? 'NULL' : '';
  }
}
