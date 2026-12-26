---
"@spinajs/http": major
"@spinajs/http-swagger": patch
"@spinajs/http-socket": patch
"@spinajs/authz-http": patch
---

A route has one method field, `Type`. Values and exports of `@spinajs/http` that nothing used are removed.

Migration:

- `route.InternalType` of `IRoute` becomes `route.Type`. A custom method decorator sets only `Type`, and it must be an HTTP method: the router mounts the route with it.
- `RouteType.FILE` becomes `RouteType.GET`. No decorator set it.
- `@Uuid(type, version)` becomes `@Uuid(type)`, and the enum `UuidVersion` is gone. The version was recorded and never checked: `@Uuid()` accepts a UUID of any version, as before.
- `markStage`, `noteRouteError`, `routeErrorOf` and `toErrorDescriptor` are no longer exported. The route chain records the stage and the error itself. Read the stage with `stageOf(res)`, read the error in an `onAround` middleware from its `proceed()`, and for an `ErrorHandlerService` list the class in `http.errors.handlers`.
