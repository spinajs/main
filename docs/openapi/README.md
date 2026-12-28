# `@spinajs/openapi`

Writes an OpenAPI 3.1 document of your HTTP API from the manifest that `spinajs build` makes, without starting the app. Paths, schemas, error answers and access rules come from your controllers, types and JSDoc tags.

## Install

```sh
npm install --save-dev @spinajs/openapi @spinajs/cli @spinajs/compiler
```

`@spinajs/cli` holds the commands. `@spinajs/compiler` is needed for `spinajs build`, which writes the manifest the generator reads.

## Features

| Feature | What it does |
| --- | --- |
| [Generate a document](01-generate-a-document.md) | Write `openapi.json` with one command, or from a script that adds security schemes |
| [How the manifest maps to the document](02-how-the-manifest-maps.md) | See what routes, types, decorators and JSDoc tags become in the document |
| [Recipes](recipes/README.md) | Step-by-step guides, from the first file to security schemes and a CI check |

## Quick start

Run the commands from the folder of the app, the one with `tsconfig.json`. `spinajs build` reads the compiled app, so compile it first.

```sh
npm run build
npx spinajs build
npx spinajs generate:openapi --title "Notes API" --doc-version 1.2.0 --server-url http://localhost:4557
# OpenAPI document written to <absolute path>/openapi.json
```

Each route in the document is one operation: `get()` of a `UsersController` is `Users_get`, with its parameters, its `200` schema and its error answers. See the [sample output](01-generate-a-document.md#sample-output).

## Not in this package

It does not serve the document: [`@spinajs/http-swagger`](../http-swagger/README.md) does that in a running app when `system.manifest.mode` is `prefer` or `require`; by default it serves its own. Socket commands and queue messages belong to [`@spinajs/asyncapi`](../asyncapi/README.md). For what the document leaves out, see [Known limits](02-how-the-manifest-maps.md#known-limits).

## Related packages

- [`@spinajs/cli`](../cli/08-command-reference.md#generateopenapi): the command reference of `generate:openapi`.
- [`@spinajs/manifest`](../manifest/README.md): the input of the generator. See the [format](../manifest/01-manifest-format.md#controllers-and-routes), [reading a manifest](../manifest/02-reading-a-manifest.md) and [tools over a manifest](../manifest/03-tools-over-a-manifest.md).
- [`@spinajs/http-swagger`](../http-swagger/README.md): serves API docs with the Swagger UI in a running app.
- [`@spinajs/client`](../client/README.md): a typed client from the same manifest.
- [`@spinajs/asyncapi`](../asyncapi/README.md): the socket and queue counterpart.
