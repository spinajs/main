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

## Options

`createAppClient(options)` of the generated file and `createClient(definition, options)` of the runtime take the same `ClientOptions`:

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `baseUrl` | `string` | required | Prefix of every request. Trailing slashes are removed. `http.controllers.route.prefix` is not added for you: include it here. |
| `fetch` | `typeof fetch` | `globalThis.fetch`, looked up on every call | Any fetch-compatible function: a test double, `undici`, a wrapper that adds tracing or retries. |
| `headers` | `() => Record<string, string> \| Promise<Record<string, string>>` | none | Called before every request, so a token can be read fresh. Names are lower-cased; a header argument of the route replaces an option header of the same name. |
| `credentials` | `RequestCredentials` | not set | Passed to `fetch`. In a browser, `include` sends the cookies the browser holds for the API origin. |
| `onProblem` | `(problem: ProblemDetails) => void` | none | Called with the problem document of a non-2xx reply, just before `ProblemError` is thrown. For logging or a global 401 handler; it does not swallow the error. |
| `parseReply` | `(route: { controller: string; name: string }, value: unknown) => unknown` | none | Gets every parsed JSON reply; its result is what the call returns, and a throw rejects the call. See [Reply parsing](reply-parsing-and-forms.md#reply-parsing). |
| `init` | `(route: { controller: string; name: string; method: string }) => RequestInit` | none | Called before every request with the route's controller key, handler name and lower-case method. What it returns is merged into the fetch options, so it can add a `signal` and replace `credentials`; `method`, `headers` and `body` stay the client's. Members `fetch` does not know pass through, such as Next.js's `next`. |

`createAppClient` generated with `--models` also takes `formats` and `models` ([Client models](models.md)), and `createServerAppClient` has [options of its own](ssr.md#the-server-client). What a reply and a `ProblemError` hold: [Calling the API](calling-the-api.md#replies).

## Generating the client

`spinajs generate:client` reads `app.manifest.json` and writes `client.ts`: one DTO type per named schema, one interface per controller, and `createAppClient`. Flags add companion files next to it:

| Flag | Writes next to `--out` |
| --- | --- |
| none | `client.ts` |
| `--hooks react-query,swr` | the [hooks files](hooks.md#generate-the-hooks) |
| `--socket-hooks` | `client.socket.ts`, and `client.socket-swr.ts` with `swr`; needs `--hooks` |
| `--zod` with `--zod-mini`, `--zod-replies`, `--zod-unsupported warn\|error` | `client.zod.ts` |
| `--models` | model types and conversions inside `client.ts` |
| `--server`, `--next` | `client.server.ts`, `client.next.ts` (`--next` implies `--server`) |
| `--mocks`, `--msw` | `client.mocks.ts`, `client.msw.ts`; `--msw` needs `--mocks` |

`--no-socket`, `--module`, `--key-prefix`, `--import-extension` and `--check` change how the files are written. [The generator](generator.md) describes each option and how a route becomes a method; the [command reference](../cli/08-command-reference.md#generateclient) lists the flags.

## Extending generated types

The generated file is build output: it starts with `Do not edit`, and the next `spinajs generate:client` overwrites it. Put your code in files next to it.

Generated DTOs are `interface`s (`UserDto`, `CreateUserDto`), because the client receives plain JSON: no class, no methods, and a date is the string the server sent. Add behaviour in one of these ways.

**(a) A class merged with the DTO interface.** The interface supplies the fields, the class the behaviour:

```ts sample
import { fromClass } from '@spinajs/client/runtime';

// In the app this comes from './generated/client.js'.
interface UserDto {
  id: number;
  email: string;
  name?: string;
}

export interface User extends UserDto {}
export class User {
  static from(dto: UserDto): User {
    return fromClass(User).decode({ ...dto });
  }

  get label(): string {
    return this.name ?? this.email;
  }
}
```

Do not write `Object.assign(new User(), dto)` here. A JSON reply with a `"__proto__"` key makes `Object.assign` run the `__proto__` setter and replace the instance's prototype with the reply's object. `fromClass` defines the keys instead of assigning them, and skips `__proto__`, `constructor` and `prototype`. Nested plain objects keep such keys as own data properties, which is harmless until a hand-written copy loop assigns them.

**(b) A wrapper around the client.** The app gets models, and every route you did not wrap passes through, because the spread keeps the generated methods:

```ts
import { createAppClient } from './generated/client.js';
import { User } from './user.js';

const raw = createAppClient({ baseUrl: 'https://api.example.com' });

export const api = {
  ...raw,
  users: {
    ...raw.users,
    get: async (id: number) => User.from(await raw.users.get(id)),
  },
};
```

A route added on the server and regenerated shows up on `api.users` with its generated types, until you wrap it.

**(c) Plain functions.** `export const label = (user: UserDto) => user.name ?? user.email;` needs no class and works on what the client returns.

**(d) Registered models.** With `--models` the client builds the instances itself: dates arrive as `Date` or luxon `DateTime`, decimals as `Decimal`, and a DTO as your class, nested relations included. The same objects can be sent back. `createAppClient({ formats, models })` replaces the wrapper of (b) for replies; see [Client models](models.md).

```ts
const api = createAppClient({
  baseUrl: 'https://api.example.com',
  formats: { 'date-time': dateCodec },
  models: { UserDto: fromClass(User) },
});

const user = await api.users.get(7); // User
```

Regenerate in CI and compile, so a server change that breaks a wrapper fails the build instead of production:

```sh
spinajs build
spinajs generate:client --out src/generated/client.ts --check   # only when the files are committed
tsc --noEmit
```
