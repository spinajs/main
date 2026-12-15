import type { Class } from '@spinajs/di';
import { createQuery, DeleteQueryBuilder } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';

/** `Model.destroy()` refuses a DELETE that is not keyed by primary keys; these are filtered by other columns. */
export function deleteFrom(model: Class<ModelBase>): DeleteQueryBuilder<unknown> {
  return createQuery(model, DeleteQueryBuilder).query;
}
