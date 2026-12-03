import { Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { ResourceNotFound } from '@spinajs/exceptions';
import { NotFoundMiddleware, RouteIndex, ServerMiddleware } from '@spinajs/http';
import type { IController, IMiddlewareContext, IPolicyGroup, IRoute, Request, Response } from '@spinajs/http';

import { GroupGate } from '../policies/v3/groups.js';

// The methods a controller route is declared with; GET routes serve HEAD.
const ROUTE_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];

async function every<T>(items: readonly T[], test: (item: T) => Promise<boolean>): Promise<boolean> {
  for (const item of items) if (!(await test(item))) return false;
  return true;
}

/**
 * Answers a request for a switched-off route group (design §22.11) before routing, with the answer of a path no route
 * serves: the route's middlewares never run and Express never lists its methods for OPTIONS or a wrong method. A path a
 * route of an open group also serves is left to the routes.
 */
export class SwitchedOffGroups extends ServerMiddleware {
  @Autoinject(Container)
  protected Container!: IContainer;

  @Autoinject(RouteIndex)
  protected Routes!: RouteIndex;

  @Autoinject(NotFoundMiddleware)
  protected NotFound!: NotFoundMiddleware;

  constructor() {
    super();
    // Last, so every other server middleware treats the request as it treats one for a path no route serves.
    this.Order = Number.MAX_SAFE_INTEGER;
  }

  public async onBefore({ req, route, controller }: IMiddlewareContext): Promise<Response | undefined> {
    const request = req as Request;
    const routes = route && controller ? [{ route, controller }] : ROUTE_METHODS.flatMap((method) => this.Routes.matchAll(method, req.path));
    if (routes.length === 0 || !(await every(routes, (r) => this.switchedOff(request, r.route, r.controller)))) return undefined;
    const answer = await this.NotFound.reply(request);
    if (answer instanceof Error) throw answer;
    return answer;
  }

  /** True when one policy scope of the route cannot pass: each of its groups holds a gate that is off. */
  protected async switchedOff(req: Request, route: IRoute, controller: IController): Promise<boolean> {
    for (const scope of [controller.Descriptor.Policies, route.Policies ?? []]) {
      if (scope.length > 0 && (await every(scope, (group) => this.holdsGateOff(group, req, route, controller)))) return true;
    }
    return false;
  }

  protected async holdsGateOff(group: IPolicyGroup, req: Request, route: IRoute, controller: IController): Promise<boolean> {
    for (const { Type, Options } of group) {
      if (typeof Type === 'string' || !(Type.prototype instanceof GroupGate)) continue;
      const gate = await this.Container.resolve(Type, Options);
      try {
        await gate.execute(req, route, controller);
      } catch (err) {
        if (err instanceof ResourceNotFound) return true;
        throw err;
      }
    }
    return false;
  }
}
