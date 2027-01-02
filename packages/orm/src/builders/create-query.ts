import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { MODELS, ORM_CONNECTION } from '../tokens.js';
import { OrmConnectionMissing, OrmException, OrmNotResolved } from '../exceptions.js';
import { whereVisible } from '../visibility.js';
import type { OrmDriver } from '../driver.js';
import type { ModelBase } from '../model.js';
import { DiscriminationMapMiddleware } from '../discrimination-middleware.js';
import { extractModelDescriptor } from '../descriptor.js';
import type { QueryBuilder } from './base.js';
import { bindScopes } from './scopes.js';
import { SelectQueryBuilder } from './select.js';
import { DeleteQueryBuilder } from './delete.js';
import { UpdateQueryBuilder } from './update.js';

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
  const dsc = extractModelDescriptor(model);

  if (!dsc) {
    throw new Error(`model ${model.name} does not have model descriptor. Use @model decorator on class`);
  }

  const registered = injectModel ? DI.getRegisteredTypes<ModelBase>(MODELS.key)?.find((x) => x.name === model.name) : undefined;

  // Query middlewares, hooks and observers choose by this model.
  if (injectModel && !registered) {
    throw new OrmException(`model ${model.name} has no @Model() of its own; give it its own @Model(), or query the model it extends`);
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
  const qr = cnt.resolve<T>(query, [driver, registered]);

  // Query scopes bind to every statement type that can carry a WHERE clause, not just selects.
  // `ModelBase.destroy()` and `ModelBase.update()` already DECLARE the scope intersection in
  // their return types ( model.ts ), so a select-only binding made those types lie at runtime.
  // InsertQueryBuilder is deliberately excluded: it has no WHERE clause to narrow.
  if (qr instanceof SelectQueryBuilder || qr instanceof DeleteQueryBuilder || qr instanceof UpdateQueryBuilder) {
    bindScopes(qr, (model as typeof ModelBase)._queryScopes);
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
