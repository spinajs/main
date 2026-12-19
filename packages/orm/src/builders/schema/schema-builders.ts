import { NewInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { QueryMethod } from '../../enums.js';
import { QueryContext } from '../../interfaces.js';
import type { OrmDriver } from '../../driver.js';
import { SchemaOperations } from '../../schema-operations.js';
import type { ISchemaDrop, SchemaDropResult } from '../../schema-operations.js';
import { QueryBuilder } from '../base.js';

/** The schema operations the engine of `driver` registers; refused when it registers none. */
export function schemaOperationsOf(container: IContainer, driver: OrmDriver): SchemaOperations {
  if (!container.hasRegistered(SchemaOperations)) {
    throw new NotSupported(`driver ${driver.constructor.name} cannot create, comment or drop schemas`);
  }

  return container.resolve(SchemaOperations, [driver]);
}

/**
 * The comment of a schema: null when it has none, undefined when the schema does not exist. No `QueryContext`, like the
 * raw catalog read it wraps: a middleware that counts selects (cache-http's `UnseenReadGuard`) never counted that read.
 */
@NewInstance()
export class SchemaCommentQueryBuilder extends QueryBuilder<string | null | undefined> {
  protected get queryMethod(): QueryMethod {
    return QueryMethod.SCHEMA;
  }

  constructor(container: IContainer, driver: OrmDriver, public readonly Schema: string) {
    super(container, driver, undefined);
  }

  protected _executeOnDriver(): Promise<string | null | undefined> {
    return schemaOperationsOf(this._container, this._driver).comment(this.Schema);
  }
}

/** Creates a schema; refused when it exists. */
@NewInstance()
export class CreateSchemaQueryBuilder extends QueryBuilder<void> {
  public Comment?: string;

  protected get queryMethod(): QueryMethod {
    return QueryMethod.SCHEMA;
  }

  constructor(container: IContainer, driver: OrmDriver, public readonly Schema: string) {
    super(container, driver, undefined);

    this.QueryContext = QueryContext.Schema;
  }

  /** Written in the same transaction as the schema, so no reader sees the schema without it. */
  public comment(comment: string): this {
    this.Comment = comment;
    return this;
  }

  protected _executeOnDriver(): Promise<void> {
    return schemaOperationsOf(this._container, this._driver).create(this.Schema, this.Comment);
  }
}

/**
 * Drops a schema the way `SchemaOperations.drop()` describes: checks `Drop.comment` under lock and leaves an empty
 * schema of that name whose relations fail with `Drop.refusal`. Run it outside a transaction.
 */
@NewInstance()
export class DropSchemaQueryBuilder extends QueryBuilder<SchemaDropResult> {
  protected get queryMethod(): QueryMethod {
    return QueryMethod.SCHEMA;
  }

  constructor(container: IContainer, driver: OrmDriver, public readonly Schema: string, public readonly Drop: ISchemaDrop) {
    super(container, driver, undefined);

    this.QueryContext = QueryContext.Schema;
  }

  protected _executeOnDriver(): Promise<SchemaDropResult> {
    return schemaOperationsOf(this._container, this._driver).drop(this.Schema, this.Drop);
  }
}
