# `@spinajs/openapi`

`manifestToOpenApi(manifest, options)` turns an `app.manifest.json` produced by `spinajs build` into an OpenAPI 3.1 document. It is a pure function: no DI, no filesystem, deterministic output. Response schemas come from the manifest's derived schemas, so every route with a declared return type has an exact `200` schema. Error responses use `application/problem+json`.

It documents what the build recorded. For the live document of a running server, with the Swagger UI, see [`@spinajs/http-swagger`](../http-swagger/README.md).

Routes a controller inherits are documented on the controller, under its path, with the types it binds (`ArticlesController extends BaseCrud<ArticleDto>` documents `GET /articles/{id}` returning `ArticleDto`, as `Articles_get`). A controller replaced with an unconditional `DI.register(Sub).as(Base)` is left out, because the runtime mounts only the subclass. A registration inside `bootstrap()`, a function, a loop or a `try` is conditional: both controllers stay, so on a path both serve generation fails with `duplicate operation` and `spinajs doctor` reports HTTP001. Register an override at module top level.

Options: `title`, `version`, `servers`, `securitySchemes` (the first scheme becomes the document-wide `security`; `security` overrides it; anonymous operations keep `security: []`), `basePath`, `routePrefix`, `etag` (default `true`; `false` when the app runs with `http.etag: false`, so no `ETag` and no 304 are documented; `generate:openapi` reads it from the configuration), `errorSchema`/`errorSchemaId` (default: the built-in RFC 9457 `ProblemDetails`).

## Install

```sh
npm install --save-dev @spinajs/openapi @spinajs/cli @spinajs/compiler
```

`@spinajs/openapi` is an optional peer of `@spinajs/cli`; without it `generate:openapi` fails with `install @spinajs/openapi to use generate:openapi`. `@spinajs/compiler` is needed for `spinajs build`, which writes the manifest the generator reads.

## Generate a document

```sh
spinajs build
spinajs generate:openapi --title "Notes API" --doc-version 1.2.0 --server-url http://localhost:4557
# OpenAPI document written to <absolute path>/openapi.json
```

| Option | Default | Meaning |
| --- | --- | --- |
| `-m, --manifest <path>` | `app.manifest.json` | Manifest to read |
| `-o, --out <path>` | `openapi.json` | File to write; missing folders are created |
| `--title <title>` | the app name | `info.title` |
| `--doc-version <version>` | `1.0.0` | `info.version` |
| `--server-url <url>` | none | One entry in `servers` |
| `--base-path <path>` | none | Literal prefix for every path, for example where a proxy mounts the app |
| `--route-prefix <prefix>` | `http.controllers.route.prefix` of the configuration | The prefix the router applies |

The command also reads `http.etag` of the configuration: with `false` it passes `etag: false`, so the document shows no `ETag` and no 304 ([Caching headers](#caching-headers)).

A route served only by a registration (a manifest entry with `mountedBy`) is left out: nothing static says that the registration runs.

### Sample output

The `app-basic` fixture of the compiler tests has a `HealthController`, a `UsersController` and an `ArticlesController` whose routes come from its base class. Its document, with title `app-basic`, version `1.0.0` and server `http://localhost:4557`, is committed as `packages/openapi/test/__snapshots__/app-basic.openapi.json`; the test fails when the output differs. An excerpt, with the snapshot's indented JSON folded to fewer lines:

```json
{
  "openapi": "3.1.0",
  "info": {
    "title": "app-basic",
    "version": "1.0.0",
    "x-spinajs-manifest-hash": "2aa41def89c2355f1d27cdbba0cfd74507ee88315c67b172bbd2c23e47c20795"
  },
  "servers": [{ "url": "http://localhost:4557" }],
  "tags": [{ "name": "Articles" }, { "name": "Health" }, { "name": "Users" }],
  "paths": {
    "/health/get": {
      "get": {
        "operationId": "Health_get",
        "tags": ["Health"],
        "parameters": [],
        "responses": {
          "200": {
            "description": "Successful response",
            "content": { "application/json": { "schema": { "$ref": "#/components/schemas/HealthController_get_Response" } } }
          }
        },
        "x-authz-anonymous": true,
        "security": []
      }
    },
    "/users/{id}": {
      "get": {
        "operationId": "Users_get",
        "tags": ["Users"],
        "parameters": [{ "name": "id", "in": "path", "required": true, "schema": { "type": "number" } }],
        "responses": {
          "200": { "description": "Successful response", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/UserDto" } } } },
          "400": { "description": "Bad request", "content": { "application/problem+json": { "schema": { "$ref": "#/components/schemas/ProblemDetails" } } } },
          "401": { "description": "Unauthorized", "content": { "application/problem+json": { "schema": { "$ref": "#/components/schemas/ProblemDetails" } } } },
          "403": { "description": "Forbidden", "content": { "application/problem+json": { "schema": { "$ref": "#/components/schemas/ProblemDetails" } } } },
          "404": { "description": "Not found", "content": { "application/problem+json": { "schema": { "$ref": "#/components/schemas/ProblemDetails" } } } }
        },
        "x-authz-permission": ["user:read"],
        "x-authz-resource": { "type": "user" }
      }
    }
  }
}
```

## How the manifest maps to the document

### Paths and operations

| Manifest | OpenAPI |
| --- | --- |
| `RouteEntry.fullPath`, with `routePrefix` and `basePath` | Path key; `:id` becomes `{id}` |
| Controller class name without a trailing `Controller`, and the handler name | `operationId`, such as `Users_get` |
| `@tags` JSDoc tag on the handler | `tags`. Without it the operation is tagged with the controller name without `Controller` |
| `@summary`, `@description`, `@deprecated` JSDoc tags | `summary`, `description`, `deprecated: true` |
| `@Deprecated()` of `@spinajs/http` on the route or its controller | `deprecated: true` |
| Every controller name and every route tag | The top-level `tags`, unique and sorted |

The JSDoc tags are described in [Documenting routes](../http-swagger/02-documenting-routes.md). Two routes with one method and path make the generator throw `duplicate operation`, naming both operation ids.

### Parameters and bodies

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

### Responses and problem+json

| Source | Response |
| --- | --- |
| Return type `void` or `undefined` | `204 No content` |
| `file` routes | `200` with `application/octet-stream`, `type: string`, `format: binary` |
| Any other return type | `200` with the derived schema as `application/json`; with no schema, a `200` that has a description only |
| `@response` JSDoc tags | The status they name. With a type, `application/json`; without one, a problem response |
| Status of each entry in the controller's `__http_error_map__` | That status, unless a row above gave it |
| A route with an `@Access` rule, its own or its controller's, that is not anonymous | `401` and `403` unless a row above gave them, also when the build could not read the rule's permissions |
| `RouteEntry.idempotency` (`@Idempotent`) | `400`, `409` with a `Retry-After` header and `422`, each only when no row above gave that status; `Idempotent-Replayed` on the `2xx` responses |
| A route with request parameters | `400`, unless a row above gave it |
| `CacheControl` or `NoStore` on the route or its controller | `Cache-Control`, `Pragma`, `Vary` and `ETag` headers on the `2xx` responses and a `304`, as [Caching headers](#caching-headers) says |
| `AuthzFieldsMiddleware` on the route or its controller (`@Access(…, { fields })`) | The `200` schema is an inline copy: every property optional and marked `x-spina-fields: '<permission>'`, the first permission of the route's `@Access`, else of its controller's. `''` when the build could not read the permission (an unread spread); the response is still marked, because the server filters it |

Every problem response uses `application/problem+json` and a `$ref` to `ProblemDetails`, the RFC 9457 body that `@spinajs/http` emits ([Error handling](../http/11-error-handling.md)). When the manifest holds a schema with `$id` `spinajs/http/ProblemDetails` it is used, else the `errorSchema` option, else the built-in RFC 9457 shape. Response codes are sorted. The default descriptions are `Bad request` (400), `Unauthorized` (401), `Forbidden` (403), `Not found` (404), `Conflict` (409), `Payload too large` (413), `Validation error` (422) and `Internal server error` (500).

### Caching headers

A route with `@Middleware(CacheControl, …)` on it or on its controller documents, on its `2xx` responses, what [`CacheControl`](../http/14-route-middlewares.md) sends:

- `Cache-Control`, with the exact value as `example` when the arguments are literals in the source (`public, max-age=300, stale-while-revalidate=60`). The route's declaration wins over its controller's, as at run time. The description says what the example cannot: a reply to a request with `Authorization`, or one that sets a cookie, goes out `private`, and a `Cache-Control` set before (the `no-store` `@spinajs/authn-http` puts on an authenticated reply) is kept.
- `Vary`, when a declaration names `vary`: the fields of the route's and the controller's declarations, each once, as both hooks add them.
- Only GET, HEAD and FILE routes: `CacheControl` does not run on the others.

A route or controller with `NoStore` documents `Cache-Control: no-store` and `Pragma: no-cache` instead, on any method; the `Vary` of a `CacheControl` still applies.

On such a route the `2xx` responses with a body (not `204`) also document `ETag`, which Express computes for them, and a GET, HEAD or FILE route gets a `304` without a body that carries the same headers: Express answers it when `If-None-Match` names the current `ETag`, also under `NoStore`. With the option `etag: false` (the app runs with `http.etag: false`) neither is documented. A file sent with `Last-Modified` may still be answered 304 to `If-Modified-Since`; the document does not show that.

The headers are added to those a response already documents: `Idempotent-Replayed` of an `@Idempotent` route stays first, and its `304` carries it too, because a replay is checked against `If-None-Match` as well. The caching headers are those of the first answer: a replayed reply carries `Idempotent-Replayed` and not `Cache-Control`. A `CacheControl` mounted through `http.routes.middlewares` is not documented: the manifest records those entries without their options.

### Access: `@Access`, `@AllowAnonymous` and `@Public`

| On the route or its controller | Operation |
| --- | --- |
| `@AllowAnonymous` | `x-authz-anonymous: true` and `security: []` |
| `@Public('reason')`, no `@Access` and no `@security` tag | `security: []`, no vendor extension. [`@Public`](../http/13-policies.md#publicreason-a-route-that-is-open-on-purpose) is metadata that says the route is open on purpose |
| `@Access('user:read')` | `x-authz-permission: ['user:read']` and `x-authz-resource: { type: 'user' }` (the part before the first `:`) |
| `@Access(...ARGS)` whose arguments the build could not read (`access: []` in the manifest) | `x-authz-permission: []` and no `x-authz-resource`. The guard still runs, so the operation keeps the document security, even with `@Public` |
| `@Public` together with `@Access` | The guard still runs: the operation keeps its `x-authz-*` security and `spinajs doctor` warns (`HTTP006`) |
| `@Public` with a `@Policy` and no `@Access` | `security: []`: the generator does not read policies, so the document shows the route as open although the guard runs. Doctor warns (`HTTP006`); name the scheme with `@security` in the route's JSDoc |
| `@security cookieAuth` or `@security cookieAuth, bearerAuth` in the route's JSDoc | `security: [{ cookieAuth: [] }]`, or one entry per scheme, any of which is enough. It wins over `@Public` and is added next to `@Access`; `@AllowAnonymous` keeps `security: []` |
| `@security []` and no `@Access` | `security: []`, also with a `@Policy`, which the generator does not read: leave the tag out on a route that a policy guards |

A `@Public` route that checks the session itself, such as `POST /auth/logout`, names its scheme with the tag. Only schemes in the `securitySchemes` option are written: a tag that names no declared scheme leaves the operation under the document-wide `security`, so it is not shown as open, and the CLI, which passes no schemes, writes no such requirement. `@spinajs/http-swagger` logs one warning for each such name when it builds the document. The routes of the framework packages name `cookieAuth`: declare your session scheme under that name.

The extensions are the ones `@spinajs/authz-http` writes into the runtime document, so the two stay comparable. A route's own `@Access` replaces the controller's; the controller's applies when the route has none.

## Library use

```ts
import { readManifest } from '@spinajs/manifest';
import { manifestToOpenApi } from '@spinajs/openapi';

const manifest = await readManifest('app.manifest.json');
const doc = manifestToOpenApi(manifest, {
  title: 'Notes API',
  version: '1.2.0',
  servers: [{ url: 'https://api.example.com' }],
  securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
});
```

| Option | Meaning |
| --- | --- |
| `title`, `version` | Required. `info.title` and `info.version` |
| `servers` | The `servers` array |
| `securitySchemes` | Placed under `components.securitySchemes`. The first one becomes the document-wide `security`; operations marked anonymous or `@Public` opt out with `security: []`, and a `@security` tag may name any of them |
| `security` | Overrides the document-wide requirement |
| `basePath`, `routePrefix` | As the CLI options above |
| `warn` | Called once for each scheme that `@security` tags name and `securitySchemes` does not declare. Not called by default |
| `etag` | `false` when the app runs with `http.etag: false`: no `ETag` header and no 304 are documented. Default `true`; the CLI reads it from the configuration |
| `errorSchema`, `errorSchemaId` | The `$id` of the problem+json schema (default `spinajs/http/ProblemDetails`) and its body when the manifest lacks it |

The CLI passes no security schemes: call the function to add them.

`info.x-spinajs-manifest-hash` holds the hash of the manifest the document came from, so two documents from one manifest are equal and a CI step can diff a committed file ([A CI recipe](../manifest/diff-and-ci.md#a-ci-recipe)).

The options are an `OpenApiOptions`. There is no hook in the generator: to say more, use the JSDoc tags above, and for what they cannot say change the returned object, which is plain data, before you write it. References are checked before the function returns, so a `$ref` that you add is yours to check:

```ts sample
import type { Manifest } from '@spinajs/manifest';
import { manifestToOpenApi } from '@spinajs/openapi';
import type { OpenApiOptions } from '@spinajs/openapi';

export function describeApi(manifest: Manifest, options: OpenApiOptions) {
  const doc = manifestToOpenApi(manifest, options);
  return { ...doc, externalDocs: { url: 'https://docs.example.com' } };
}
```

## Known limits

- Only HTTP routes are described. Socket commands and queue messages belong to the [AsyncAPI document](../asyncapi/README.md); policies are left out.
- The document is as precise as the derived types. [JSDoc constraint tags](../validation/09-dto-constraints-jsdoc.md) on DTO properties carry `format`, `minLength` and the like into the schemas.
- The document has no middleware answers other than the caching headers above: the manifest holds route middlewares by name and literal arguments only, so there is no `429` of `@RateLimit`, no `X-RateLimit-*` header and no `x-rate-limit`. Document such an answer with `@response` when a generated client needs it ([middleware answers](../http-swagger/07-openapi-builder.md#important-behaviour)).

## Related

- [Recipes](recipes/README.md): task-by-task guides to generating, describing, using and checking the document.
- [Command reference](../cli/08-command-reference.md#generateopenapi)
- [`@spinajs/client`](../client/README.md): a typed client from the same manifest.
- [`@spinajs/asyncapi`](../asyncapi/README.md): the socket and queue counterpart.
- [Manifest format](../manifest/01-manifest-format.md#controllers-and-routes), [Reading a manifest](../manifest/02-reading-a-manifest.md) and [Tools over a manifest](../manifest/03-tools-over-a-manifest.md): the input of the generator.
