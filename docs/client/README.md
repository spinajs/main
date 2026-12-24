# `@spinajs/client`

A typed HTTP client for a SpinaJS application, generated from its manifest. Each route becomes a method with the argument and reply types of your controller. It calls `fetch` through a small runtime without dependencies, so it runs in browsers, Node and edge runtimes.

## Install

```sh
npm install @spinajs/client
npm install --save-dev @spinajs/cli @spinajs/compiler
```

## Features

### Generated client

| Feature | What it does |
| --- | --- |
| [The generator](generator.md) | Choose which files to write, run it from a script, check committed files in CI |
| [Calling the API](calling-the-api.md) | Set the options, send arguments and files, handle errors, add your own auth and retries |
| [Client models](models.md) | Get and send `Date`, `Decimal` or your classes; needs `--models` and registered codecs |
| [Extending generated types](extending-generated-types.md) | Write methods, wrappers or functions for the DTOs without editing the generated file |

### Front ends

| Feature | What it does |
| --- | --- |
| [Hooks](hooks.md) | Fetch and change data in React with React Query or SWR; needs `--hooks` |
| [Server rendering](ssr.md) | Call the API as a visitor, prefetch for hooks (`--server`), Next.js cache tags (`--next`) |
| [Sockets](sockets.md) | Type `@spinajs/http-socket-client` with your server's contracts; optional React hooks |

### Checks and forms

| Feature | What it does |
| --- | --- |
| [zod schemas](zod.md) | Check a form with the server's rules before you send it; needs `--zod` |
| [Reply parsing and form errors](reply-parsing-and-forms.md) | Check replies with zod (needs `--zod-replies`), show the server's errors on form fields |
| [Server checks in the browser](formats.md) | Check one value as the server does, without zod: email, decimal, length, number |

### Testing

| Feature | What it does |
| --- | --- |
| [Mocks](mocks.md) | Get mock data and a fake client from the manifest (`--mocks`), MSW handlers (`--msw`) |
| [Recipes](recipes/README.md) | Step-by-step guides, from the first generated client to tests without a server |

## Quick start

```sh
spinajs build
spinajs generate:client --out src/generated/client.ts
```

```ts
import { ProblemError } from '@spinajs/client/runtime';
import { createAppClient } from './generated/client.js';

const api = createAppClient({
  baseUrl: 'https://api.example.com',
  headers: async () => ({ authorization: `Bearer ${await token()}` }),
});

try {
  const user = await api.users.get(7); // UsersController.get(@Param() id: number)
  console.log(user.email);
} catch (err) {
  if (err instanceof ProblemError) console.error(err.status, err.problem.title);
  else throw err;
}
```

What else `createAppClient` takes: [Options](calling-the-api.md#options).

## Not in this package

The client keeps no cache, repeats no request and sets no timeout: React Query, SWR or [a few lines of your own](calling-the-api.md#timeouts-cancelling-and-retries) add those. It opens no sockets: [`@spinajs/http-socket-client`](../http-socket-client/README.md) does.

## Entry points and requirements

| Import | Holds | Runs in |
| --- | --- | --- |
| `@spinajs/client` | the generator, and everything of `/runtime` | Node |
| `@spinajs/client/runtime` | `createClient`, `ProblemError`, `fromClass`, `applyProblem`, ... | anywhere with `fetch` |
| `@spinajs/client/codecs` | codecs for luxon, decimal.js, big.js and `bigint` | anywhere |
| `@spinajs/client/formats` | the server's checks as functions | anywhere |
| `@spinajs/client/mocks` | the mock sampler | tests and stories |

Application code imports from `/runtime`, never from `@spinajs/client` itself, which would pull the generator into the bundle.

Install a library only for the files you generate for it: `@tanstack/react-query` 5, `swr` 2.2 or later, `react`, `zod` 4.1 or later, `next` 16, `msw` 3, and `@spinajs/http-socket-client` for socket hooks.

## Related packages

- [`@spinajs/cli`](../cli/08-command-reference.md#generateclient): runs `generate:client`; the reference lists every flag.
- [`@spinajs/compiler`](../compiler/README.md): writes the manifest that the generator reads.
- [`@spinajs/http`](../http/README.md): the controllers behind the client, and the [error replies](../http/11-error-handling.md) it throws as `ProblemError`.
- [`@spinajs/http-socket-client`](../http-socket-client/README.md): the connection that the generated socket contracts and hooks work on.
- [`@spinajs/openapi`](../openapi/README.md): the same routes as an OpenAPI document, for clients in other languages.
