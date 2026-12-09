import { NewInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { QueryMethod } from '../../enums.js';
import { QueryContext, SchemaExistsCompiler, TablesInCompiler } from '../../interfaces.js';
import type { ICompilerOutput } from '../../interfaces.js';
import type { OrmDriver } from '../../driver.js';
import { QueryBuilder } from '../base.js';

/** Whether a schema exists; each driver registers the `SchemaExistsCompiler` that reads its catalog. */
@NewInstance()
export class SchemaExistsQueryBuilder extends QueryBuilder {
  protected get queryMethod(): QueryMethod {
    return QueryMethod.SCHEMA;
  }

  constructor(container: IContainer, driver: OrmDriver, public readonly Schema: string) {
    super(container, driver, undefined);

    this.QueryContext = QueryContext.Select;
  }

  public toDB(): ICompilerOutput {
    return this._container.resolve<SchemaExistsCompiler>(SchemaExistsCompiler, [this]).compile();
  }
}

/**
 * The tables and views of a schema, the connection's default schema when `Schema` is undefined; each driver registers
 * the `TablesInCompiler` that reads its catalog.
 */
@NewInstance()
export class TablesInQueryBuilder extends QueryBuilder {
  protected get queryMethod(): QueryMethod {
    return QueryMethod.SCHEMA;
  }

  constructor(container: IContainer, driver: OrmDriver, public readonly Schema?: string) {
    super(container, driver, undefined);

    this.QueryContext = QueryContext.Select;
  }

  public toDB(): ICompilerOutput {
    return this._container.resolve<TablesInCompiler>(TablesInCompiler, [this]).compile();
  }
}
