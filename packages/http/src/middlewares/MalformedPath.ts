import { Injectable } from '@spinajs/di';
import { BadRequest } from '@spinajs/exceptions';

import { ServerMiddleware } from '../interfaces.js';
import type { IMiddlewareContext } from '../interfaces.js';

/**
 * Refuses a path with malformed percent-encoding (`/files/%ZZ`) as `BadRequest`. Left to the router, it fails while
 * decoding a route parameter with a `URIError` whose message quotes the path.
 */
@Injectable(ServerMiddleware)
export class MalformedPathMiddleware extends ServerMiddleware {
  constructor() {
    super();
    this.Order = 1;
  }

  public onBefore(ctx: IMiddlewareContext): void {
    try {
      decodeURIComponent(ctx.req.path);
    } catch {
      throw new BadRequest('request path is not valid percent-encoding');
    }
  }
}
