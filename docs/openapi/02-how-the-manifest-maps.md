# How the manifest maps to the document

The generator documents what `spinajs build` recorded in `app.manifest.json`. These tables show what the recorded facts become in the OpenAPI document.

## Paths and operations

| Manifest | OpenAPI |
| --- | --- |
| `RouteEntry.fullPath`, with `routePrefix` and `basePath` | Path key; `:id` becomes `{id}` |
| Controller class name without a trailing `Controller`, and the handler name | `operationId`, such as `Users_get` |
| `@tags` JSDoc tag on the handler | `tags`. Without it the operation is tagged with the controller name without `Controller` |
| `@summary`, `@description`, `@deprecated` JSDoc tags | `summary`, `description`, `deprecated: true` |
| `@Deprecated()` of `@spinajs/http` on the route or its controller | `deprecated: true` |
| Every controller name and every route tag | The top-level `tags`, unique and sorted |

The JSDoc tags are described in [Documenting routes](../http-swagger/02-documenting-routes.md). Two routes with one method and path make the generator throw `duplicate operation`, naming both operation ids.

Routes a controller inherits are documented on the controller, under its path, with the types it binds (`ArticlesController extends BaseCrud<ArticleDto>` documents `GET /articles/{id}` returning `ArticleDto`, as `Articles_get`). A controller replaced with an unconditional `DI.register(Sub).as(Base)` is left out, because the runtime mounts only the subclass. A registration inside `bootstrap()`, a function, a loop or a `try` is conditional: both controllers stay, so on a path both serve generation fails with `duplicate operation` and `spinajs doctor` reports HTTP001. Register an override at module top level.

## Parameters and bodies

Parameters and request bodies follow `ParamEntry.wire`:

| `wire` | OpenAPI |
| --- | --- |
| `value` in query/path/header/cookie | parameter with the derived `schema` |
| `json` in query/path/header/cookie | parameter with `content: { 'application/json': { schema } }` |
| `whole` query, path or headers (`@QueryField`, `@ParamField`, `@HeadersField`) | one parameter per DTO property, `form` style in the query |
| `whole` body (`@Body`, `@BodyField`, `@FromXml`) | request body is the DTO schema (`application/xml` for `@FromXml`) |
| `whole` body read as bytes (`@RawBody`, `@RequestStream`) | `application/octet-stream`, `type: string`, `format: binary` |
| `field` body | one object request body keyed by the field names |
| `multipart` | `multipart/form-data` object; `multiple` is an array of parts |
| `none` | omitted (injected by the framework) |
| `RouteEntry.idempotency` (`@Idempotent`) | header parameter `Idempotency-Key`, `required` as the route sets it, unless the route declares that header itself |

A parameter without `wire` throws: the manifest was built by a compiler that does not record it. A `{name}` in the path with no matching parameter gets a required string path parameter.

## Responses and problem+json

| Source | Response |
| --- | --- |
| Return type `void` or `undefined` | `204 No content` |
| `file` routes | `200` with `application/octet-stream`, `type: string`, `format: binary` |
| Any other return type | `200` with the derived schema as `application/json`; with no schema, a `200` that has a description only |
| `@response` JSDoc tags | The status they name, as a problem response. A type in the tag gives no schema: the build records its text only |
| Status of each entry in the controller's `__http_error_map__` | That status, unless a row above gave it |
| A route with an `@Access` rule, its own or its controller's, that is not anonymous | `401` and `403` unless a row above gave them, also when the build could not read the rule's permissions |
| `RouteEntry.idempotency` (`@Idempotent`) | `400`, `409` with a `Retry-After` header and `422`, each only when no row above gave that status; `Idempotent-Replayed` on the `2xx` responses |
| An `@ExportRequest()` argument | The export types on the `200`, a `406` and a `400`, as [Paged lists and exports](#paged-lists-and-exports) says |
| `RouteEntry.pagination` with `wire: 'headers'` (`@Paged()`) | The paging headers on the `2xx` responses |
| A route with request parameters | `400`, unless a row above gave it |
| `CacheControl` or `NoStore` on the route or its controller | `Cache-Control`, `Pragma`, `Vary` and `ETag` headers on the `2xx` responses and a `304`, as [Caching headers](#caching-headers) says |
| `AuthzFieldsMiddleware` on the route or its controller (`@Access(…, { fields })`) | The `200` schema is an inline copy: every property optional and marked `x-spina-fields: '<permission>'`, the first permission of the route's `@Access`, else of its controller's. `''` when the build could not read the permission (a call or an unread spread); the response is still marked, because the server filters it |

Every problem response, which is every error above but the `406` of an export, uses `application/problem+json` and a `$ref` to `ProblemDetails`, the RFC 9457 body that `@spinajs/http` emits ([Error handling](../http/11-error-handling.md)). When the manifest holds a schema with `$id` `spinajs/http/ProblemDetails` it is used, else the `errorSchema` option, else the built-in RFC 9457 shape. Response codes are sorted. The default descriptions are `Bad request` (400), `Unauthorized` (401), `Forbidden` (403), `Not found` (404), `Conflict` (409), `Payload too large` (413), `Validation error` (422) and `Internal server error` (500).

## Paged lists and exports

A list marked [`@Paged()`](../http/33-built-in-route-middlewares.md#paged) documents `X-Total-Count`, `Content-Range` and `Link`, or only `Link` with `{ by: 'cursor' }`. The build marks only a route that answers an array of rows; a `@Paged()` route with another reply gets no headers here.

A route with [`@ExportRequest()`](../http/10-responses.md#exports-through-accept) documents:

- On its `200`, one entry per export type next to the JSON body: `{ type: 'string' }` for a `text/...` type, `{ type: 'string', format: 'binary' }` for any other. A route whose return type is only `ExportResponse` has no JSON body.
- A `406` for a client whose `Accept` names no type on offer. It has no body schema, because the route does not answer a problem document.
- A `400` for an export over the row cap.

A `400` or `406` the route documents itself stays. The types are:

| `exportTypes` option | `@ExportRequest()` | `@ExportRequest({ types })` |
| --- | --- | --- |
| given | every type of the option | the types of the option that the route names |
| left out, as by `generate:openapi` | none | the types the route names |

With no type left nothing is added, neither the `406` nor the `400`. The build reads `types` written as literals or through a `const`. Options it cannot read, such as the result of a call, count as a bare `@ExportRequest()`, and so does a `types` list with one such member; the build reports `CMP001`.

## Caching headers

A route with `@Middleware(CacheControl, …)` on it or on its controller documents, on its `2xx` responses, what [`CacheControl`](../http/33-built-in-route-middlewares.md#cachecontrol-and-nostore) sends:

- `Cache-Control`, with the exact value as `example` when the arguments are literals in the source (`public, max-age=300, stale-while-revalidate=60`). The route's declaration wins over its controller's, as at run time. The description says what the example cannot: a reply to a request with `Authorization`, or one that sets a cookie, goes out `private`, and a `Cache-Control` set before (the `no-store` `@spinajs/authn-http` puts on an authenticated reply) is kept.
- `Vary`, when a declaration names `vary`: the fields of the route's and the controller's declarations, each once, as both hooks add them.
- Only GET, HEAD and FILE routes: `CacheControl` does not run on the others.

A route or controller with `NoStore` documents `Cache-Control: no-store` and `Pragma: no-cache` instead, on any method; the `Vary` of a `CacheControl` still applies.

On such a route the `2xx` responses with a body (not `204`) also document `ETag`, which Express computes for them, and a GET, HEAD or FILE route gets a `304` without a body that carries the same headers: Express answers it when `If-None-Match` names the current `ETag`, also under `NoStore`. With the option `etag: false` (the app runs with `http.etag: false`) neither is documented. A file sent with `Last-Modified` may still be answered 304 to `If-Modified-Since`; the document does not show that.

The headers are added to those a response already documents: `Idempotent-Replayed` of an `@Idempotent` route stays first, and its `304` carries it too, because a replay is checked against `If-None-Match` as well. The caching headers are those of the first answer: a replayed reply carries `Idempotent-Replayed` and not `Cache-Control`. A `CacheControl` mounted through `http.routes.middlewares` is not documented: the manifest records those entries without their options.

## Access: `@Access`, `@AllowAnonymous` and `@Public`

| On the route or its controller | Operation |
| --- | --- |
| `@AllowAnonymous` | `x-authz-anonymous: true` and `security: []` |
| `@Public('reason')` and no `@Access` | `security: []`, no vendor extension. [`@Public`](../http/13-policies.md#publicreason-a-route-that-is-open-on-purpose) is metadata that says the route is open on purpose |
| `@Access('user:read')` | `x-authz-permission: ['user:read']` and `x-authz-resource: { type: 'user' }` (the part before the first `:`) |
| `@Access(...ARGS)` whose arguments the build could not read (`access: []` in the manifest) | `x-authz-permission: []` and no `x-authz-resource`. The guard still runs, so the operation keeps the document security, even with `@Public` |
| `@Public` together with `@Access` | The guard still runs: the operation keeps its `x-authz-*` security and `spinajs doctor` warns (`HTTP006`) |
| `@Public` with a `@Policy` and no `@Access` | `security: []`: the generator does not read policies, so the document shows the route as open although the guard runs. Doctor warns (`HTTP006`); describe the guard in the route's JSDoc |

The extensions are the ones `@spinajs/authz-http` writes into the runtime document, so the two stay comparable. A route's own `@Access` replaces the controller's; the controller's applies when the route has none.

## Known limits

- Only HTTP routes are described. Socket commands and queue messages belong to the [AsyncAPI document](../asyncapi/README.md); policies are left out.
- The document is as precise as the derived types. [JSDoc constraint tags](../validation/09-dto-constraints-jsdoc.md) on DTO properties carry `format`, `minLength` and the like into the schemas.
- The document has no middleware answers other than the caching headers, the paging headers and the `@Idempotent` answers above: the manifest holds route middlewares by name and literal arguments only, so there is no `429` of `@RateLimit`, no `X-RateLimit-*` header and no `x-rate-limit`. Document such an answer with `@response` when a generated client needs it ([middleware answers](../http-swagger/07-openapi-builder.md#important-behaviour)).

## Related

- [Describe schemas and responses with types and JSDoc](recipes/02-describe-schemas-and-responses.md): a controller and the document it gives.
- [Generate a document](01-generate-a-document.md): the command, the function and their options.
- [Manifest format](../manifest/01-manifest-format.md#controllers-and-routes): the entries on the left side of the tables.
