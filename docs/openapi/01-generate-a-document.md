# Generate a document

Write the OpenAPI document with `spinajs generate:openapi`, or call `manifestToOpenApi(manifest, options)` from your own script. The function is pure: no DI, no filesystem, deterministic output.

## With the command

`@spinajs/openapi` is an optional peer of `@spinajs/cli`; without it `generate:openapi` fails with `install @spinajs/openapi to use generate:openapi`.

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

The command also reads `http.etag` of the configuration: with `false` it passes `etag: false`, so the document shows no `ETag` and no 304 ([Caching headers](02-how-the-manifest-maps.md#caching-headers)).

The command cannot know which table formats the app exports: a renderer states its media type in code that runs in the app, and the build does not record it. A route with a bare `@ExportRequest()` is therefore documented without its files. Name the types, `@ExportRequest({ types: ['text/csv'] })`, or call the function with `exportTypes`.

A route served only by a registration (a manifest entry with `mountedBy`) is left out: nothing static says that the registration runs. The exception is a subclass that [replaces a loaded controller](02-how-the-manifest-maps.md#paths-and-operations).

## Sample output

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
| `securitySchemes` | Placed under `components.securitySchemes`. The first one becomes the document-wide `security`; operations marked anonymous or `@Public` opt out with `security: []` |
| `security` | Overrides the document-wide requirement |
| `basePath`, `routePrefix` | As the CLI options above |
| `etag` | `false` when the app runs with `http.etag: false`: no `ETag` header and no 304 are documented. Default `true`; the CLI reads it from the configuration |
| `exportTypes` | Media types the app exports lists in: the `MediaType` of every registered [`TabularRenderer`](../templates/10-tabular-renderers.md). See [Paged lists and exports](02-how-the-manifest-maps.md#paged-lists-and-exports). The CLI passes none; the document `@spinajs/http-swagger` serves passes those of the running app |
| `errorSchema`, `errorSchemaId` | The `$id` of the problem+json schema (default `spinajs/http/ProblemDetails`) and its body when the manifest lacks it |

The CLI passes no security schemes: call the function to add them.

The options are an `OpenApiOptions`.

### Add or override something

There is no hook in the generator: to say more, use the [JSDoc tags](02-how-the-manifest-maps.md#paths-and-operations), and for what they cannot say change the returned object, which is plain data, before you write it. References are checked before the function returns, so a `$ref` that you add is yours to check:

```ts sample
import type { Manifest } from '@spinajs/manifest';
import { manifestToOpenApi } from '@spinajs/openapi';
import type { OpenApiOptions } from '@spinajs/openapi';

export function describeApi(manifest: Manifest, options: OpenApiOptions) {
  const doc = manifestToOpenApi(manifest, options);
  return { ...doc, externalDocs: { url: 'https://docs.example.com' } };
}
```

### Check for drift

`info.x-spinajs-manifest-hash` holds the hash of the manifest the document came from, so two documents from one manifest and the same options are equal and a CI step can diff a committed file ([A CI recipe](../manifest/diff-and-ci.md#a-ci-recipe)).

## Related

- [How the manifest maps to the document](02-how-the-manifest-maps.md): what the manifest facts become.
- [Feed the document to clients, gateways and Swagger UI](recipes/03-feed-clients-and-gateways.md): a full script around `manifestToOpenApi()`.
- [Check the document in CI](recipes/04-check-the-document-in-ci.md): fail a pull request when the committed file is stale.
