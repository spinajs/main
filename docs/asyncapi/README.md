# `@spinajs/asyncapi`

`manifestToAsyncApi(manifest, { title, version, serverUrl?, errorSchemaId? })` turns an `app.manifest.json` into an AsyncAPI 3.0 document that describes the socket commands and events, the queue messages and the workflow signals of the app. It is a pure function: no DI, no filesystem, deterministic output.

For the HTTP routes, see [`@spinajs/openapi`](../openapi/README.md).

## Install

```sh
npm install --save-dev @spinajs/asyncapi @spinajs/cli @spinajs/compiler
```

`@spinajs/asyncapi` is an optional peer of `@spinajs/cli`; without it `generate:asyncapi` fails with `install @spinajs/asyncapi to use generate:asyncapi`. `@spinajs/compiler` is needed for `spinajs build`.

## Features

| Feature | What it does |
| --- | --- |
| [Generate a document](01-generate-a-document.md) | Write `asyncapi.json` with one command, or from a script that adds an error reply |
| [How the manifest maps to the document](02-how-the-manifest-maps.md) | Find what each command, event, message and workflow signal gives in the document |

## Recipes

Step-by-step guides, from the first document to a CI drift check: [asyncapi recipes](recipes/README.md).

## Related packages

- [Command reference](../cli/08-command-reference.md#generateasyncapi)
- [Typed contracts](../http-socket-common/06-typed-contracts.md): the TypeScript form of the same socket API.
- [Socket controllers](../http-socket/02-controllers.md)
- [Manifest format](../manifest/01-manifest-format.md) and [Reading a manifest](../manifest/02-reading-a-manifest.md)
