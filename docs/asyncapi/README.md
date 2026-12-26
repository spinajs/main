# `@spinajs/asyncapi`

Writes an AsyncAPI 3.0 document of your socket commands and events, queue messages and workflow signals from the manifest that `spinajs build` makes, without starting the app. Names, schemas and permissions come from your decorators and types.

## Install

```sh
npm install --save-dev @spinajs/asyncapi @spinajs/cli @spinajs/compiler
```

`@spinajs/cli` holds the commands. `@spinajs/compiler` is needed for `spinajs build`, which writes the manifest the generator reads.

## Features

| Feature | What it does |
| --- | --- |
| [Generate a document](01-generate-a-document.md) | Write `asyncapi.json` with one command, or from a script that adds an error reply |
| [How the manifest maps to the document](02-how-the-manifest-maps.md) | See what commands, events, queue messages and workflow signals become in the document |
| [Recipes](recipes/README.md) | Step-by-step guides, from the first document to a CI drift check |

## Quick start

Run the commands from the folder of the app, the one with `tsconfig.json`. `spinajs build` reads the compiled app, so compile it first.

```sh
npm run build
npx spinajs build
npx spinajs generate:asyncapi --title "Notes" --doc-version 1.2.0 --server-url ws://localhost:4557
# AsyncAPI document written to <absolute path>/asyncapi.json
```

A command `send` of a `@SocketController('chat')` is the channel `socket/chat/send`, with a `request` and a `reply` message. See the [sample output](01-generate-a-document.md#sample-output).

## Not in this package

It does not describe HTTP routes: [`@spinajs/openapi`](../openapi/README.md) does. Messages that the server pushes to rooms or connections, socket policies and socket middleware are not in the document. See [Known limits](02-how-the-manifest-maps.md#known-limits).

## Related packages

- [`@spinajs/cli`](../cli/08-command-reference.md#generateasyncapi): the command reference of `generate:asyncapi`.
- [`@spinajs/manifest`](../manifest/README.md): the input of the generator. See the [format](../manifest/01-manifest-format.md#socket-controllers-and-contracts), [reading a manifest](../manifest/02-reading-a-manifest.md) and [tools over a manifest](../manifest/03-tools-over-a-manifest.md).
- [`@spinajs/http-socket`](../http-socket/02-controllers.md): the socket controllers the document describes.
- [`@spinajs/http-socket-common`](../http-socket-common/06-typed-contracts.md): typed contracts, the TypeScript form of the same socket API.
- [`@spinajs/openapi`](../openapi/README.md): the HTTP counterpart.
