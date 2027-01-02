import { NewInstance } from '@spinajs/di';
import { Middleware } from '../decorators.js';
import { RouteMiddleware } from '../interfaces.js';
import type { IRouteMiddlewareDoc } from '../interfaces.js';

export type PagedBy = 'offset' | 'cursor';

/**
 * Documents the paging headers of a list route. The headers themselves come from the route's `PagedOk` or `CursorOk`
 * reply. Mounted by {@link Paged}.
 */
@NewInstance()
export class PagedMiddleware extends RouteMiddleware {
  constructor(public readonly by: PagedBy = 'offset') {
    super();
  }

  public override documentation(): IRouteMiddlewareDoc {
    if (this.by === 'cursor') {
      return { headers: { Link: { description: 'RFC 8288 link to the next page, rel="next", which can be empty; absent when no page follows', type: 'string' } } };
    }
    return {
      headers: {
        'X-Total-Count': { description: 'Rows the list matches before paging', type: 'integer' },
        'Content-Range': { description: '`items <first>-<last>/<total>`; `items */<total>` for a page without rows', type: 'string' },
        Link: { description: 'RFC 8288 links to the first, previous, next and last page; only the next one when they are longer than 2048 characters', type: 'string' },
      },
    };
  }
}

/** Marks a list route that answers `PagedOk`, or `CursorOk` with `by: 'cursor'`: see {@link PagedMiddleware}. */
export function Paged(options: { by?: PagedBy } = {}) {
  return Middleware(PagedMiddleware, options.by ?? 'offset');
}
