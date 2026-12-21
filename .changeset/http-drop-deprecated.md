---
'@spinajs/http': major
'@spinajs/compiler': patch
'@spinajs/manifest': patch
'@spinajs/http-swagger': patch
'@spinajs/cache-http': patch
---

Breaking: the deprecated `@Model()` parameter decorator and `ParameterType.FromModel` are removed (use `@FromModel()` or `@AsModel()` of `@spinajs/orm-http`), as are the `RequestStorage` class (`HttpServer` sets `req.storage` itself), the `FromJsonFile` alias (use `FromJSONFile`) and the `QueryFieldRouteArg`, `HeadersFieldRouteArg`, `ParamFieldRouteArg` aliases (use `QueryFieldRouteArgs`, `HeadersFieldRouteArgs`, `ParamFieldRouteArgs`). The compiler, the manifest diff, the OpenAPI builder and the cache-http body check no longer know the `FromModel` kind.
