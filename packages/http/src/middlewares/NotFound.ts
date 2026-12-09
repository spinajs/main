import { Injectable } from '@spinajs/di';
import { Exception, ResourceNotFound } from '@spinajs/exceptions';

import { HTTP_STATUS_CODE } from '../interfaces.js';
import type { Request, Response } from '../interfaces.js';
import { toProblem } from '../problem.js';
import { allowedMethodsOf, routePathOf } from '../reply-pipeline.js';
import { NotAllowed } from '../response-methods/notAllowed.js';

// Named for the problem title ("Method Not Allowed"); answered here, never thrown.
class MethodNotAllowed extends Exception {}

/**
 * The answer for a request no static folder, route or middleware answered. `HttpServer` mounts it after routing,
 * before {@link ErrorHandlerMiddleware}. Replace it with `DI.register(Mine).as(NotFoundMiddleware)`.
 */
@Injectable()
export class NotFoundMiddleware {
  /**
   * An error goes to {@link ErrorHandlerMiddleware} (`ResourceNotFound` answers 404 through the error map); a `Response`
   * is sent as it is. Either way the reply goes through the reply pipeline. A path routes serve with other methods only
   * answers 405 with the `Allow` list Express's OPTIONS answer gives for it.
   */
  public reply(req: Request): Error | Response | Promise<Error | Response> {
    const allowed = allowedMethodsOf(req);
    if (allowed) {
      const problem = toProblem(new MethodNotAllowed('Method not allowed'), HTTP_STATUS_CODE.NOT_ALLOWED, { includeStack: false, includeFields: [], isProduction: true, instance: routePathOf(req) });
      return new NotAllowed(problem, { Headers: [{ Name: 'Allow', Value: allowed.join(', ') }] });
    }
    // The caller knows what it sent; echoing the path would reflect its input into the body and the error log line.
    return new ResourceNotFound('Route not found');
  }
}
