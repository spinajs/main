# `@spinajs/openapi`

`manifestToOpenApi(manifest, options)` turns an `app.manifest.json` produced by `spinajs build` into an OpenAPI 3.1 document. It is a pure function: no DI, no filesystem, deterministic output. Response schemas come from the manifest's derived schemas, so every route with a declared return type has an exact `200` schema. Error responses use `application/problem+json`.

It documents what the build recorded. For the live document of a running server, with the Swagger UI, see [`@spinajs/http-swagger`](../http-swagger/README.md).

Options: `title`, `version`, `servers`, `securitySchemes` (the first scheme becomes the document-wide `security`; `security` overrides it; anonymous operations keep `security: []`), `basePath`, `routePrefix`, `etag` (default `true`; `false` when the app runs with `http.etag: false`, so no `ETag` and no 304 are documented; `generate:openapi` reads it from the configuration), `errorSchema`/`errorSchemaId` (default: the built-in RFC 9457 `ProblemDetails`).

## Install

```sh
npm install --save-dev @spinajs/openapi @spinajs/cli @spinajs/compiler
```

`@spinajs/openapi` is an optional peer of `@spinajs/cli`; without it `generate:openapi` fails with `install @spinajs/openapi to use generate:openapi`. `@spinajs/compiler` is needed for `spinajs build`, which writes the manifest the generator reads.

## Features

| Feature | What it does |
| --- | --- |
| [Generate a document](01-generate-a-document.md) | Write `openapi.json` with one command, or from a script that adds security schemes |
| [How the manifest maps to the document](02-how-the-manifest-maps.md) | Find what each route, type, decorator and JSDoc tag gives in the document |

## Related packages

- [Recipes](recipes/README.md): task-by-task guides to generating, describing, using and checking the document.
- [Command reference](../cli/08-command-reference.md#generateopenapi)
- [`@spinajs/client`](../client/README.md): a typed client from the same manifest.
- [`@spinajs/asyncapi`](../asyncapi/README.md): the socket and queue counterpart.
- [Manifest format](../manifest/01-manifest-format.md#controllers-and-routes), [Reading a manifest](../manifest/02-reading-a-manifest.md) and [Tools over a manifest](../manifest/03-tools-over-a-manifest.md): the input of the generator.
