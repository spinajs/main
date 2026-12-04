import type { IQueryMiddleware } from '../interfaces.js';

/** One added during the before hooks would get its after hook without its before hook. */
export function hasExecutionHooks(middleware: IQueryMiddleware): boolean {
  return middleware.beforeQueryExecution !== undefined || middleware.afterQueryExecution !== undefined || middleware.transactional !== undefined;
}
