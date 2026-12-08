import { BaseController, BasePath, Body, IDEMPOTENCY_DOC, Middleware, Ok, Post, RouteMiddleware } from '@spinajs/http';
import type { IRouteMiddlewareDoc } from '@spinajs/http';

// `@Idempotent()` resolves its store when the route registers, which needs a database; this documents the same 400.
class IdempotencyDocMiddleware extends RouteMiddleware {
  public override documentation(): IRouteMiddlewareDoc {
    return { responses: { '400': { description: IDEMPOTENCY_DOC.answers['400'] } } };
  }
}

/**
 * A route that reads an argument under a middleware that documents its own 400.
 * @tags RateLimited
 */
@BasePath('arguments')
export class ArgumentsController extends BaseController {
  @Post()
  @Middleware(IdempotencyDocMiddleware)
  public refused(@Body() name: string) {
    return new Ok({ name });
  }
}
