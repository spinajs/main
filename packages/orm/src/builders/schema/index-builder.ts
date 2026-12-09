import { Container, Inject, NewInstance } from '@spinajs/di';
import { QueryMethod } from '../../enums.js';
import { QueryContext, IndexQueryCompiler } from '../../interfaces.js';
import type { ICompilerOutput } from '../../interfaces.js';
import type { OrmDriver } from '../../driver.js';
import type { SchemaTouch } from '../../schema-touches.js';
import { Builder } from '../base.js';

@NewInstance()
@Inject(Container)
export class IndexQueryBuilder extends Builder {
  protected get queryMethod(): QueryMethod {
    return QueryMethod.SCHEMA;
  }

  public Name: string;
  public Unique: boolean;
  public NullsNotDistinct: boolean;
  public Table: string;
  public Columns: string[];
  public Drop: boolean;

  constructor(container: Container, driver: OrmDriver) {
    super(container, driver);

    this.QueryContext = QueryContext.Schema;
  }

  public name(name: string) {
    this.Name = name;

    return this;
  }

  public unique() {
    this.Unique = true;

    return this;
  }

  /** With `unique()`: the index treats NULLs as equal; only a dialect whose profile declares `nullsNotDistinct` compiles it. */
  public nullsNotDistinct() {
    this.NullsNotDistinct = true;

    return this;
  }

  public table(name: string) {
    this.Table = name;

    return this;
  }

  public columns(colNames: string[]) {
    this.Columns = colNames;

    return this;
  }

  /** Drops the index named by `name()` on `table()` instead of creating it. */
  public drop() {
    this.Drop = true;

    return this;
  }

  protected schemaTouches(): SchemaTouch {
    // A dialect may drop an index by its name alone; the table it belonged to is then unknown.
    return this.Table === undefined ? 'all' : [this.Table];
  }

  public toDB(): ICompilerOutput {
    return this._container.resolve<IndexQueryCompiler>(IndexQueryCompiler, [this]).compile();
  }
}
