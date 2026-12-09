import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { MODELS, ORM_CONNECTION } from '../tokens.js';
import { OrmConnectionMissing, OrmNotResolved } from '../exceptions.js';
import type { IModelDescriptor, ISelectQueryBuilder, QueryScope } from '../interfaces.js';
import type { IQueryStatement } from '../statements.js';
import type { OrmDriver } from '../driver.js';
import type { ModelBase } from '../model.js';
import { DiscriminationMapMiddleware } from '../discrimination-middleware.js';
import { extractModelDescriptor } from '../descriptor.js';
import type { QueryBuilder } from './base.js';
import { SelectQueryBuilder } from './select.js';
import { DeleteQueryBuilder } from './delete.js';
import { UpdateQueryBuilder } from './update.js';

export function _descriptor(model: Class<any>) {
  return extractModelDescriptor(model);
}

/**
 * Adds the read filters of a `@SoftDelete` / `@Archived` model, `DeletedAt IS NULL` and `ArchivedAt IS NULL`, marked
 * `Scope` so that `withDeleted()` / `withArchived()` find them. Returns the statements it added.
 *
 * A filter is added only when its column is in the model's reflected columns: the schema cannot filter on a column it
 * does not expose, and a model whose table info has not loaded yet keeps working.
 */
export function whereVisible(query: ISelectQueryBuilder, descriptor: IModelDescriptor): IQueryStatement[] {
  const added: IQueryStatement[] = [];
  for (const column of [descriptor.SoftDelete?.DeletedAt, descriptor.Archived?.ArchivedAt]) {
    if (!column || !descriptor.Columns?.some((c) => c.Name === column)) {
      continue;
    }

    query.whereNull(column);
    const statement = query.Statements.at(-1);
    if (statement) {
      statement.Scope = true;
      added.push(statement);
    }
  }

  return added;
}

/**
 * Helper function to create query based on model
 *
 * @param model - source model for query
 * @param query - query class
 * @param injectModel - should inject model information into query, if not, query will return raw data
 * @param via - runs the query on this connection instead of the model's own - one on the same server
 *        ( see `IDriverOptions.SharedServer` ). The table stays qualified with the model's database.
 *
 * @returns
 */
export function createQuery<T extends QueryBuilder>(model: Class<any>, query: Class<T>, injectModel = true, via?: OrmDriver) {
  const dsc = _descriptor(model);

  if (!dsc) {
    throw new Error(`model ${model.name} does not have model descriptor. Use @model decorator on class`);
  }

  if (!DI.check('OrmConnection')) {
    throw new OrmNotResolved(`${model.name}: the Orm has not created its connections yet; inject or resolve the Orm first`);
  }

  const own = DI.resolve(ORM_CONNECTION, [dsc.Connection, model]);

  if (!own) {
    throw new OrmConnectionMissing(`model ${model.name} have invalid connection ${dsc.Connection}, please check your db config file or model connection name`, dsc.Connection!);
  }

  const driver = via ?? own;

  const cnt = driver.Container;
  const models = DI.getRegisteredTypes<ModelBase>(MODELS.key) ?? [];
  const qr = cnt.resolve<T>(query, [driver, injectModel ? models.find((x) => x.name === model.name) : undefined]);

  // Query scopes bind to every statement type that can carry a WHERE clause, not just selects.
  // `ModelBase.destroy()` and `ModelBase.update()` already DECLARE the scope intersection in
  // their return types ( model.ts ), so a select-only binding made those types lie at runtime.
  // InsertQueryBuilder is deliberately excluded: it has no WHERE clause to narrow.
  if (qr instanceof SelectQueryBuilder || qr instanceof DeleteQueryBuilder || qr instanceof UpdateQueryBuilder) {
    const scope = (model as any)._queryScopes as QueryScope;
    if (scope) {
      Object.getOwnPropertyNames((scope as any).__proto__)
        .filter((x) => x !== 'constructor')
        .forEach(function (property) {
          if (typeof (scope as any)[property] === 'function') {
            (qr as any)[property] = (scope as any)[property].bind(qr);
          }
        });
    }
  }

  qr.attachMiddleware(new DiscriminationMapMiddleware(dsc));
  qr.setTable(dsc.TableName);

  if (qr instanceof SelectQueryBuilder) {
    whereVisible(qr, dsc);
  }

  if (own.Options.Database) {
    qr.database(own.Options.Database);
  }

  return {
    query: qr,
    description: dsc,
    model,
    container: driver.Container,
  };
}
