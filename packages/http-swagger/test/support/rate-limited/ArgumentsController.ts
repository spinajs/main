import { BaseController, BasePath, Body, Middleware, Ok, Post, RouteMiddleware, idempotencyDocumentation } from '@spinajs/http';
import type { IRouteMiddlewareDoc } from '@spinajs/http';

// `@Idempotent()` resolves its store when the route registers, which needs a database; this documents what it documents.
class IdempotencyDocMiddleware extends RouteMiddleware {
  public override documentation(): IRouteMiddlewareDoc {
    return idempotencyDocumentation(true);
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
