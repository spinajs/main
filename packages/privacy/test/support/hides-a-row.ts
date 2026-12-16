import { AsyncLocalStorage } from 'node:async_hooks';

import { CaptureReadScope, DeleteQueryBuilder, QueryMiddleware, SelectQueryBuilder, UpdateQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';

const inCapture = new AsyncLocalStorage<true>();

export class FlaggingCaptureScope extends CaptureReadScope {
  public run<T>(fn: () => Promise<T>): Promise<T> {
    return inCapture.run(true, fn);
  }
}

/** Stands in for an authorization filter: hides one row from every statement outside the capture read scope. */
export class HidesARow extends QueryMiddleware {
  public static hidden: { readonly model: string; readonly id: number } | undefined;

  public beforeQueryExecution(query: QueryBuilder): void {
    const hidden = HidesARow.hidden;
    if (!hidden || query.Model?.name !== hidden.model || inCapture.getStore()) return;
    if (query instanceof SelectQueryBuilder) query.where('Id', '!=', hidden.id);
    if (query instanceof UpdateQueryBuilder) query.where('Id', '!=', hidden.id);
    if (query instanceof DeleteQueryBuilder) query.where('Id', '!=', hidden.id);
  }
}
