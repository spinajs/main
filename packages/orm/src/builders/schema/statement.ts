import type { IContainer } from '@spinajs/di';
import { QueryMethod } from '../../enums.js';
import { QueryContext } from '../../interfaces.js';
import type { OrmDriver } from '../../driver.js';
import type { SchemaTouch } from '../../schema-touches.js';
import { QueryBuilder } from '../base.js';

/** Base of the schema statements: the query middlewares registered for `QueryMethod.SCHEMA` run for each of them. */
export abstract class SchemaStatement<T = any> extends QueryBuilder<T> {
  protected get queryMethod(): QueryMethod {
    return QueryMethod.SCHEMA;
  }
}

export abstract class DropStatement extends SchemaStatement {
  public Exists = false;

  /** Adds IF EXISTS, so dropping something that is not there is no error. */
  public ifExists() {
    this.Exists = true;
    return this;
  }
}

/** DROP TABLE and DROP VIEW. */
export abstract class DropRelationStatement extends DropStatement {
  constructor(container: IContainer, driver: OrmDriver, name: string, database?: string) {
    super(container, driver, undefined);

    this.setTable(name);

    if (database) {
      this.database(database);
    }

    this.QueryContext = QueryContext.Schema;
  }

  protected schemaTouches(): SchemaTouch {
    return [this.Table];
  }
}
