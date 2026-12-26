# Route chain building blocks

`BaseController` builds the handlers of a route from exported functions, and every service name in the `http.*` configuration is resolved by one of them. You need this page when you write a controller base class of your own, a test of one part of the chain, a server middleware that matches paths, or a configuration key that lists services. An application with normal controllers needs none of it.

## The handlers of a route

`BaseController.resolve()` calls these functions in this order, per route:

| Function | Returns |
| --- | --- |
| `buildRoutePath(basePath, route, prefix?)` | The Express path; see [Path rules](02-controllers-and-routing.md#path-rules). |
| `resolveRouteMiddlewares(descriptor, route, container, globals?)` | The `RouteMiddleware` instances: global ones, then the controller's, then the route's. A global one the controller or the route declares too is left out. |
| `resolveRoutePolicies(descriptor, route, container, cfg, log, controllerName, path)` | `IResolvedRoutePolicies`: the policy groups of the controller and of the route, kept apart because both must pass. Throws `RouteRegistrationException` for a configuration key that names no policy. |
| `buildRouteHandlers(options: IRouteChainOptions)` | All Express handlers of the route, in order. It calls `onRegister` of each enabled middleware first. |

`buildRouteHandlers()` puts these together, and each can be used alone:

| Function | Returns |
| --- | --- |
| `createPolicyGate(policies, route, controller, log, basePath?)` | The handler that runs the [policies](13-policies.md). |
| `createActionHandler(controller, route, storage, derived?)` | The handler that reads the arguments, runs the action in the request storage and puts its result in `res.locals.response`. |
| `extractRouteArgs(route, req, res, controllerName, derived?)` | The argument values, without `req`, `res` and `next`. |
| `createOnErrorHandler(...)` | The [route error handlers](11-error-handling.md#services-and-extension-points). |

`ControllerActionHost` is the type of controller they take: an `IController` whose actions are read by name.

> [!CAUTION]
> Mount the array `buildRouteHandlers()` returns as a whole. A chain you put together from single handlers has no policy check unless you add `createPolicyGate()` before the action.

## Routes and decorators

| Export | Use |
| --- | --- |
| `Route(callback)` | Makes a decorator for a class or a method. `callback(controller, route, target, propertyKey, index)` changes the descriptors; `route` is `null` on a class. |
| `Parameter(type, schema?, options?)` | Makes the callback of a [route argument decorator](05-custom-route-arguments.md). |
| `routeParamSchemaFor(type)` | The schema an argument of type `Number`, `String` or `Boolean` is checked with when it declares none; `null` for another type. |
| `captureControllerSourceFile()` | The file the calling decorator is used in, read from the stack. The decorators store it as `IControllerDescriptor.SourceFile`. |

A decorator that marks routes, for a policy or a middleware to read:

```ts sample
import { BaseController, BasePath, Get, IMiddlewareContext, IRoute, Middleware, Ok, Route, RouteMiddleware } from '@spinajs/http';

declare module '@spinajs/http' {
  interface IRoute {
    Audit?: string;
  }
}

/** Names the audit event of a route. */
export const Audited = (event: string) =>
  Route((_controller, route: IRoute | null) => {
    if (route) {
      route.Audit = event;
    }
  });

export class AuditMiddleware extends RouteMiddleware {
  public isEnabled(route: IRoute) {
    return route.Audit !== undefined;
  }

  public onFinish(ctx: IMiddlewareContext) {
    console.log(ctx.route?.Audit, ctx.res.statusCode);
  }
}

@BasePath('contracts')
@Middleware(AuditMiddleware)
export class ContractsController extends BaseController {
  @Get('signed')
  @Audited('contracts.list')
  public signed() {
    return new Ok([]);
  }
}
```

## Finding a route by path

`RouteIndex` knows every mounted route; [Server middlewares](15-server-middlewares.md#services-and-extension-points) shows how to use it. Its members:

| Member | Returns |
| --- | --- |
| `match(method, path)` | The `IRouteMatch` (`route`, `controller`, `path`) the router serves the request with, or `undefined`. |
| `matchAll(method, path)` | Every route that could serve it. Empty when one of them is not known to the index, so a check that needs all of them fails closed. |
| `all()` | Every mounted route. |
| `version` | A number that changes when routes are added. Use it to drop a cache built from the routes. |
| `unmounted` | `true` when routes exist but the controllers router is not mounted. |

`RoutePathMatcher<T>` matches a path against patterns of your own, with the rules of the Express router: parameters, letter case, a slash at the end, and `HEAD` served by `GET`. The exempt paths of the [CSRF guard](23-csrf-guard.md) use it.

```ts sample
import { RoutePathMatcher } from '@spinajs/http';

const limits = new RoutePathMatcher<number>();
limits.add('/reports/:id/export', 2, 'POST');
limits.add('/reports/:id', 50); // every method

limits.match('POST', '/Reports/7/export/'); // 2
limits.match('GET', '/reports/7'); // 50
limits.match('GET', '/users'); // undefined
```

`add()` throws for a path or a method Express refuses, so add the patterns at startup. Both classes read parts of the router that Express does not document. `checkRouterInternals()` runs in their constructors and fails the start with `InvalidOperation` when the installed Express does not have them.

## Services named in configuration

`resolveConfiguredTypes(key, base, entries, container)` turns the entries of a configuration key into classes, with the rules `http.routes.middlewares`, `http.upload.middlewares` and `http.errors.handlers` follow. An entry is a class name, a class, or `{ service, options }`. `base` (`ServiceBase`) is the class each entry must extend; it may be abstract.

It returns one `IConfiguredType` per entry: the `type`, the `entry` as written, and its `options`. An entry that names no registered subclass of `base` throws `InvalidOption` with the key and the entry. It does not create instances.

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { resolveConfiguredTypes } from '@spinajs/http';

export abstract class ExportFormat {
  public abstract write(rows: object[]): string;
}

@Injectable(ExportFormat)
export class JsonLines extends ExportFormat {
  public write(rows: object[]) {
    return rows.map((r) => JSON.stringify(r)).join('\n');
  }
}

export function configuredFormats(entries: unknown[]): Promise<ExportFormat[]> {
  const types = resolveConfiguredTypes('reports.formats', ExportFormat, entries, DI.RootContainer);
  return Promise.all(types.map(({ type, options }) => DI.resolve<ExportFormat>(type, options === undefined ? [] : [options])));
}
```

## Schemas from the manifest

With a [manifest](../manifest/README.md) in effect, an argument that declares no schema is checked against the one the compiler derived from its type. A controller base that does not use `BaseController.resolve()` keeps that check by passing the validators along:

| Export | Use |
| --- | --- |
| `classLineage(type, fileOf)` | The class and its bases (`LineageClass[]`), own first. `fileOf` returns the source file of a class. |
| `derivedValidatorsOf(options: DerivedValidatorsOptions)` | Compiles the checks of one route (`DerivedArgValidators`), or `undefined` without a manifest entry. Pass the result as `derived` to `createActionHandler()`, `extractRouteArgs()` or `buildRouteHandlers()`. |
| `withDerivedValidators(validators, extract)` | Runs `extract` with these checks active. `extractRouteArgs()` does it for you. |
| `derivedValidatorOf(param)` | The active check (`DerivedArgCheck`) of one argument, inside `extract`. It throws `ValidationFailed`, or returns the value to build the argument from. Its `scalar` (`ScalarSchemaType`) tells a [custom route argument](05-custom-route-arguments.md) that the value is a plain string, number or boolean. |

## Related

- [Controllers and routing](02-controllers-and-routing.md): what the chain does per request.
- [Route middlewares](14-route-middlewares.md) and [Policies](13-policies.md).
- [Custom route arguments](05-custom-route-arguments.md).
