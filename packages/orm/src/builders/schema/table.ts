import { Container, Inject, NewInstance } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { ColumnType, QueryMethod } from '../../enums.js';
import { TruncateTableQueryCompiler, TableQueryCompiler, AlterTableQueryCompiler, QueryContext, TableExistsCompiler, DropTableCompiler, TableCloneQueryCompiler } from '../../interfaces.js';
import type { ICompilerOutput } from '../../interfaces.js';
import type { OrmDriver } from '../../driver.js';
import type { SchemaTouch } from '../../schema-touches.js';
import { TableKeyOperations } from '../../table-key-operations.js';
import { QueryBuilder } from '../base.js';
import { foldSelect } from '../internal.js';
import { SelectQueryBuilder } from '../select.js';
import { ForeignKeyBuilder } from './foreign-key.js';
import { ColumnQueryBuilder, AlterColumnQueryBuilder } from './column.js';
import { DropRelationStatement, SchemaStatement } from './statement.js';

@NewInstance()
export class TableExistsQueryBuilder extends SchemaStatement {
  constructor(container: Container, driver: OrmDriver, name: string) {
    super(container, driver, undefined);

    this.setTable(name);

    this.QueryContext = QueryContext.Select;
  }
  public toDB(): ICompilerOutput {
    return this._container.resolve<TableExistsCompiler>(TableExistsCompiler, [this]).compile();
  }
}

@NewInstance()
export class DropTableQueryBuilder extends DropRelationStatement {
  public toDB(): ICompilerOutput {
    return this._container.resolve<DropTableCompiler>(DropTableCompiler, [this]).compile();
  }
}

/** What CREATE TABLE and ALTER TABLE share: one method per `ColumnType`, put on the prototype at the end of this file. */
abstract class ColumnsStatement<C extends ColumnQueryBuilder> extends SchemaStatement {
  protected _columns: C[] = [];

  public get Columns() {
    return this._columns;
  }

  constructor(container: Container, driver: OrmDriver, name: string) {
    super(container, driver, undefined);

    this.setTable(name);

    this.QueryContext = QueryContext.Schema;
  }

  protected abstract newColumn(name: string, type: ColumnType, args: unknown[]): C;

  public int: (name: string) => C;
  public bigint: (name: string) => C;
  public tinyint: (name: string) => C;
  public smallint: (name: string) => C;
  public mediumint: (name: string) => C;

  public text: (name: string) => C;
  public tinytext: (name: string) => C;
  public mediumtext: (name: string) => C;
  public longtext: (name: string) => C;
  public string: (name: string, length?: number) => C;

  /**
   * Alias for binary(name, 16 ) - uuids are stored as 16-byte BINARY to match
   * the UuidConverter ( which writes a dashed uuid as a 16-byte buffer ).
   */
  public uuid(name: string) {
    return this.binary(name, 16);
  }

  public float: (name: string, precision?: number, scale?: number) => C;
  public double: (name: string, precision?: number, scale?: number) => C;
  public decimal: (name: string, precision?: number, scale?: number) => C;
  public boolean: (name: string) => C;
  public bit: (name: string) => C;

  public date: (name: string) => C;
  public dateTime: (name: string) => C;
  public time: (name: string) => C;
  public timestamp: (name: string) => C;
  public enum: (name: string, values: any[]) => C;
  public set: (name: string, allowed: string[]) => C;
  public json: (name: string) => C;

  public binary: (name: string, size: number) => C;

  public tinyblob: (name: string) => C;
  public mediumblob: (name: string) => C;
  public longblob: (name: string) => C;
}

@NewInstance()
export class AlterTableQueryBuilder extends ColumnsStatement<AlterColumnQueryBuilder> {
  public NewTableName: string;

  public DroppedColumns: string[] = [];

  /** The column lists of the unique keys `dropUnique()` drops, in call order. */
  public DroppedUniques: string[][] = [];

  protected newColumn(name: string, type: ColumnType, args: unknown[]): AlterColumnQueryBuilder {
    return new AlterColumnQueryBuilder(this.Container, name, type, ...args);
  }

  /**
   * Renames table
   *
   * @param newTableName - new table name
   */
  public rename(newTableName: string) {
    this.NewTableName = newTableName;
  }

  public dropColumn(column: string) {
    this.DroppedColumns.push(column);
  }

  /**
   * Drops every unique key over exactly `columns`, in that order, whatever name the database gave it; the primary key
   * and partial indexes never match, and with no match the execution throws `OrmException`. Executed by the driver's
   * `TableKeyOperations`, in an `alterTable()` that changes nothing else.
   */
  public dropUnique(columns: string[]): void {
    this.DroppedUniques.push([...columns]);
  }

  protected schemaTouches(): SchemaTouch {
    return this.NewTableName === undefined ? [this.Table] : [this.Table, this.NewTableName];
  }

  // Each engine finds the keys in its catalog and picks the statements that drop them, so there is no SQL to compile.
  protected async _executeOnDriver(): Promise<unknown> {
    if (this.DroppedUniques.length === 0) {
      return await super._executeOnDriver();
    }

    this.refuseMixedChanges();
    if (!this._container.hasRegistered(TableKeyOperations)) {
      throw new NotSupported(`driver ${this._driver.constructor.name} cannot drop a unique key`);
    }

    const keys = this._container.resolve(TableKeyOperations, [this._driver]);
    for (const columns of this.DroppedUniques) {
      await keys.dropUnique(this.Table, columns);
    }
  }

  private refuseMixedChanges(): void {
    if (this._columns.length > 0 || this.DroppedColumns.length > 0 || this.NewTableName !== undefined) {
      throw new NotSupported(`a unique key of ${this.Table} is dropped by statements the driver picks: drop a unique key in an alterTable() of its own`);
    }
  }

  public toDB(): ICompilerOutput[] {
    if (this.DroppedUniques.length > 0) {
      throw new NotSupported(`a unique key of ${this.Table} is dropped by statements the driver picks after reading its catalog, which no compiled statement expresses: execute the alterTable() instead`);
    }

    return this._container.resolve<AlterTableQueryCompiler>(AlterTableQueryCompiler, [this]).compile();
  }
}

@NewInstance()
export class TableQueryBuilder extends ColumnsStatement<ColumnQueryBuilder> {
  public ifExists(): TableQueryBuilder {
    this._checkExists = true;
    return this;
  }

  /**
   * Mark table as temporary
   */
  public temporary(): TableQueryBuilder {
    this._temporary = true;
    return this;
  }

  public get ForeignKeys() {
    return this._foreignKeys;
  }

  protected _foreignKeys: ForeignKeyBuilder[] = [];

  protected _comment = '';

  protected _charset = '';

  protected _checkExists!: boolean;

  protected _temporary = false;

  public get CheckExists() {
    return this._checkExists;
  }

  public get Temporary() {
    return this._temporary;
  }

  protected newColumn(name: string, type: ColumnType, args: unknown[]): ColumnQueryBuilder {
    return new ColumnQueryBuilder(this.Container, name, type, ...args);
  }

  public increments(name: string) {
    return this.int(name).autoIncrement().notNull().primaryKey();
  }

  public comment(comment: string) {
    this._comment = comment;
  }

  public charset(charset: string) {
    this._charset = charset;
  }

  public foreignKey(foreignKey: string) {
    const builder = new ForeignKeyBuilder();
    builder.foreignKey(foreignKey);
    this._foreignKeys.push(builder);

    return builder;
  }

  protected schemaTouches(): SchemaTouch {
    return [this.Table];
  }

  public toDB(): ICompilerOutput | ICompilerOutput[] {
    return this._container.resolve<TableQueryCompiler>(TableQueryCompiler, [this]).compile();
  }
}

@NewInstance()
@Inject(Container)
export class TruncateTableQueryBuilder extends QueryBuilder {
  protected get queryMethod(): QueryMethod {
    return QueryMethod.TRUNCATE;
  }

  constructor(protected container: Container, protected driver: OrmDriver) {
    super(container, driver);
  }

  public toDB(): ICompilerOutput {
    return this._container.resolve<TruncateTableQueryCompiler>(TruncateTableQueryCompiler, [this.Container, this]).compile();
  }
}

@NewInstance()
@Inject(Container)
export class CloneTableQueryBuilder extends SchemaStatement {
  protected _cloneSrc: string;

  protected _temporary: boolean;

  protected _shallow: boolean;

  protected _filter!: SelectQueryBuilder;

  public get CloneSource() {
    return this._cloneSrc;
  }

  public get Temporary() {
    return this._temporary;
  }

  public get Shallow() {
    return this._shallow;
  }

  public get Filter() {
    return this._filter;
  }

  constructor(protected container: Container, protected driver: OrmDriver) {
    super(container, driver);

    this._shallow = true;
    this._cloneSrc = '';
    this._temporary = false;
  }

  /**
   * Clones table structure without data
   * Shorthand for createTable(( table) => table.clone("new"));
   *
   * @param srcTable - source table name
   * @param newTable - target table name
   */
  public shallowClone(srcTable: string, newTable: string) {
    this.setTable(newTable);
    this._cloneSrc = srcTable;

    return this;
  }

  /**
   * Clones table with data
   *
   * @param srcTable - source table name
   * @param newTable - target table name
   * @param filter - data filter, set null if all data is to be cloned
   */
  public deepClone(srcTable: string, newTable: string, filter?: (query: SelectQueryBuilder) => void) {
    this.setTable(newTable);
    this._cloneSrc = srcTable;
    this._shallow = false;

    if (filter) {
      this._filter = new SelectQueryBuilder(this._container, this._driver);
      this._filter.setTable(this._cloneSrc);
      filter(this._filter);
    }

    return this;
  }

  protected schemaTouches(): SchemaTouch {
    return [this.Table];
  }

  public toDB(): ICompilerOutput[] {
    if (this._filter instanceof SelectQueryBuilder) {
      foldSelect(this._filter, this);
    }
    return this._container.resolve<TableCloneQueryCompiler>(TableCloneQueryCompiler, [this]).compile();
  }
}

for (const type of Object.values(ColumnType)) {
  Reflect.set(ColumnsStatement.prototype, type, function (this: ColumnsStatement<ColumnQueryBuilder>, name: string, ...args: unknown[]) {
    const column = this.newColumn(name, type, args);
    this._columns.push(column);
    return column;
  });
}
