# `@spinajs/client`

A typed HTTP client for a SpinaJS application, generated from its manifest. The package has two parts: a generator, which runs in Node as `spinajs generate:client`, and a small runtime without dependencies, which the generated code calls in browsers, Node and edge runtimes.

It sends requests with `fetch`. It keeps no cache, repeats nothing and sets no timeout: React Query, SWR or a few lines of your own add those. Sockets go through [`@spinajs/http-socket-client`](../http-socket-client/README.md).

## Install

```sh
npm install @spinajs/client
npm install --save-dev @spinajs/cli @spinajs/compiler
```

Install a library only for the files you generate for it: `@tanstack/react-query` 5, `swr` 2.2 or later, `react`, `zod` 4.1 or later, `next` 16, `msw` 3, and `@spinajs/http-socket-client` for socket hooks.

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

## Features

| Page | What it covers |
| --- | --- |
| [Calling the API](calling-the-api.md) | Arguments, uploads, replies, errors, authentication, timeouts, cancelling, retries, hand-written route tables |
| [The generator](generator.md) | Options, files, how routes become methods, errors, use from a script |
| [Client models](models.md) | Replies and arguments as `Date`, `DateTime`, `Decimal` and your own classes |
| [Hooks](hooks.md) | React Query and SWR hooks, keys, invalidation, infinite queries |
| [Server rendering](ssr.md) | A client per request, prefetching, Next.js cache tags |
| [Sockets](sockets.md) | Typed socket contracts and React hooks for events and streams |
| [zod schemas](zod.md) | Schemas as strict as the server, for forms |
| [Reply parsing and form errors](reply-parsing-and-forms.md) | Checking replies, server errors on form fields |
| [Mocks](mocks.md) | Mock data, a fake client, MSW handlers |
| [Server checks in the browser](formats.md) | Single checks: `isEmail`, `isDecimal`, lengths, coercion |
| [Recipes](recipes/README.md) | Task-by-task guides with working code |

### Entry points

| Import | Holds | Runs in |
| --- | --- | --- |
| `@spinajs/client` | the generator, and everything of `/runtime` | Node |
| `@spinajs/client/runtime` | `createClient`, `ProblemError`, `fromClass`, `applyProblem`, ... | anywhere with `fetch` |
| `@spinajs/client/codecs` | codecs for luxon, decimal.js, big.js and `bigint` | anywhere |
| `@spinajs/client/formats` | the server's checks as functions | anywhere |
| `@spinajs/client/mocks` | the mock sampler | tests and stories |

Application code imports from `/runtime`, never from `@spinajs/client` itself, which would pull the generator into the bundle.
