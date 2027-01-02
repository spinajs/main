# Calling the API

`createAppClient(options)` of the generated `client.ts` returns one object per controller with one method per route. This page covers the options of the client, what a call sends, what it gives back, and what an app adds itself: authentication, retries, timeouts and cancelling.

## Create the client

```ts
import { createAppClient } from './generated/client.js';

export const api = createAppClient({
  baseUrl: 'https://api.example.com',
  headers: async () => ({ authorization: `Bearer ${await session.token()}` }),
});

const user = await api.users.get(7); // UserDto
```

The client holds its options and no other state: no cache, no open connection. Creating a second one with other options costs nothing. The options are [below](#options). On a server that renders pages use `createServerAppClient` of `client.server.ts`, one per request ([Server rendering](ssr.md#the-server-client)).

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

`createAppClient` generated with `--models` also takes `formats` and `models` ([Client models](models.md)), and `createServerAppClient` has [options of its own](ssr.md#the-server-client).

## Arguments

A method takes one argument per route parameter the client sends, in the controller's order. How each value travels comes from its decorator:

| Server parameter | Pass | Sent as |
| --- | --- | --- |
| `@Param()` | the value | one percent-encoded path segment; a wildcard (`*path`) takes `string[]` |
| `@Query()` of a string, number, boolean, bigint or date | the value | `name=value` |
| `@Query()` of a DTO or an array | the object or the array | `name=<json>` |
| `@QueryField()` | the object | one query key per property; an array property repeats its key |
| `@Body()` | the DTO | the JSON body. Several `@Body()` parameters, or one of a scalar type, become one object keyed by parameter name |
| `@Header()`, `@Cookie()` | the value | a header, or an entry of `Cookie`; a DTO as JSON |
| `@File()`, `@Files()`, `@FormField()`, `@Form()` | `Blob \| File`, an array of them, a value, an object | parts of one `multipart/form-data` body |

- `undefined` and `null` send nothing. A missing path argument throws `TypeError`.
- A path value of `''`, `.` or `..` throws `TypeError` before the request, because URL parsing would turn it into another path (`/users/../avatar` is `/avatar`).
- Query strings are flat. A `Date` is sent as ISO text; any other object in a flat query throws `TypeError`.
- A CR, LF or a character beyond Latin-1 in a header value throws `TypeError`. Encode such values yourself.
- Browsers drop the `Cookie` header from `fetch` without an error, so cookie arguments work from Node and other server runtimes only. In a browser set `credentials: 'include'`.
- `@RawBody()`, `@RequestStream()` and `@FromXml()` arguments go out as JSON unless you pass a `Blob` holding the exact bytes or the XML text.

### Uploads

A file argument is a `Blob` or a `File`. The runtime builds the `FormData` and lets `fetch` set the boundary:

```ts
const input = document.querySelector<HTMLInputElement>('#avatar')!;
await api.users.avatar(7, input.files![0]);

// In Node:
import { openAsBlob } from 'node:fs';
await api.users.avatar(7, await openAsBlob('avatar.png', { type: 'image/png' }));
```

`fetch` reports no upload progress. For a progress bar send the file with `XMLHttpRequest` instead.

## Replies

| Reply | The call resolves to |
| --- | --- |
| 2xx with `json` in its `content-type` | the parsed JSON, then what `parseReply` makes of it, then [model conversion](models.md) |
| 2xx with another `content-type`, or none | the text of the body, `''` for an empty one |
| 204, or a route that returns `void` | `undefined` |
| anything not 2xx | rejects with `ProblemError` |

- The type of a method is what the server declares. The runtime does not check a reply against it: turn that on with [reply parsing](reply-parsing-and-forms.md#reply-parsing).
- A JSON reply is plain data: a date is a string, a class is an object. [Client models](models.md) converts them.
- An empty body with a JSON `content-type` rejects with `SyntaxError`. Answer 204 from the server instead.
- **Fields the caller may not see.** A route with `@Access(..., { fields })`, or a socket command with `fields`, returns only the properties the caller's permission covers. Its reply type is `Redacted<Dto>`, in which every property, nested ones included, is optional.

### List replies

A route marked [`@Paged()`](../http/10-responses.md#list-replies) sends the rows as an array and the paging data in headers. The call puts both back together:

| Route | The call resolves to | Read from |
| --- | --- | --- |
| `@Paged()`, `PagedOk<Row[]>` | `{ items: Row[]; total: number }` | `X-Total-Count` |
| `@Paged({ by: 'cursor' })`, `CursorOk<Row[]>` | `{ items: Row[]; next: string \| null }` | the `rel="next"` target of `Link`; `null` without one |

The cursor is read from the link under the name of the route's `cursor` or `after` argument, and under `after` for a route with neither. When `param` of `CursorOk` is another name, `next` is always `null`.

These are the shapes of `Page<Row>` and `CursorPage<Row>`, so [the infinite hooks](hooks.md#infinite-queries) work for both kinds of route.

- **No total.** Without `X-Total-Count`, `total` is the number of rows in the reply, so an infinite list stops after one page. This happens when a browser may not read the header: SpinaJS [always exposes it](../http/16-cors.md), but a proxy or gateway that answers CORS itself has to name `X-Total-Count` and `Link` in `Access-Control-Expose-Headers`. A reply stored by `@ResponseCache` of `@spinajs/cache-http` lacks the header too.
- **A route that pages both ways.** What the call resolves to follows `by` of `@Paged()`, and the client drops the other one: of an offset list whose `Link` names a cursor it gives `{ items, total }`.
- **Adding `@Paged()` to a route** that answered a plain array keeps the body, but a client generated afterwards returns the page object instead of the array.

### Downloads and streams

Every reply is read to its end, and one that is not JSON is read as text, which damages binary data. Fetch a file yourself, with the same base URL and headers:

```ts sample
export async function downloadReport(baseUrl: string, token: string, id: number): Promise<Blob> {
  const response = await fetch(`${baseUrl}/reports/${id}/file`, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`download failed: HTTP ${response.status}`);
  return response.blob();
}
```

The client does not read a reply piece by piece. Read [server-sent events](../http/30-server-sent-events.md) with the browser's `EventSource`, and typed streams from a socket stream command ([Sockets](sockets.md)).

## Errors

| Thrown | When |
| --- | --- |
| `ProblemError` | the server answered with a status outside 200 to 299 |
| `TypeError` from the client | an argument cannot be sent (above), or a codec cannot read or write a value |
| `TypeError` from `fetch` | no answer: offline, DNS, TLS, CORS |
| `DOMException` named `TimeoutError` or `AbortError` | the signal you passed ended the call |
| `SyntaxError` | a JSON reply that does not parse |
| your parser's error | `parseReply` threw |

```ts sample
import { ProblemError } from '@spinajs/client/runtime';

export async function orUndefined<T>(call: Promise<T>): Promise<T | undefined> {
  try {
    return await call;
  } catch (err) {
    if (err instanceof ProblemError && err.status === 404) return undefined;
    throw err;
  }
}
```

`ProblemError.status` is the HTTP status. `ProblemError.problem` is the body (`ProblemDetails`): `type`, `title` and `status`, and `detail`, `instance`, `code` and `errors` when the server sent them with the right type. Other members of the body, such as `stack`, are dropped. A body that is not a JSON object, such as a proxy's HTML page, becomes `detail`. `problem.status` is read from the body, so decide on `err.status`.

`onProblem` sees every non-2xx reply just before the error is thrown. It is for logging or a global redirect at 401. It cannot turn the error into a result, and it is not called when no answer came.

Validation errors on form fields: [Reply parsing and form errors](reply-parsing-and-forms.md#form-errors). A worked example: [Handle API errors](recipes/03-handle-api-errors.md).

## Authentication

- **Bearer token.** Return it from `headers`. The function runs before every call, so it can read or refresh the token.
- **Session cookie.** Set `credentials: 'include'` in the browser. The API must allow the page's origin with credentials ([CORS](../http/16-cors.md)).
- **On a server.** Forward the visitor's headers with `createServerAppClient`. A client created once for all requests would send one visitor's cookie with everybody's calls.

A header argument of a route replaces a header of the same name from `headers`. Refreshing a token after a 401 and repeating the call is in [Authenticate calls](recipes/02-authenticate-calls.md).

## Timeouts, cancelling and retries

The client sets no timeout and repeats nothing. `init` and `fetch` are the two places to add both.

`init(route)` runs before every call and adds options to that `fetch`, so it can give each call its own signal:

```ts
const api = createAppClient({ baseUrl, init: () => ({ signal: AbortSignal.timeout(10_000) }) });
```

No method takes a signal. To cancel one call, make a client for it:

```ts
const options = { baseUrl: 'https://api.example.com', credentials: 'include' as const };
export const cancellable = (signal: AbortSignal) => createAppClient({ ...options, init: () => ({ signal }) });

const search = new AbortController();
const found = cancellable(search.signal).users.list({ search: 'an' });
search.abort(); // `found` rejects with an AbortError
```

The generated React hooks do not pass on the signal of React Query: when a component unmounts, the request runs to its end and its answer goes into the cache.

A retry goes into `fetch`. Repeat only what is safe to run twice, GET and HEAD:

```ts sample
const RETRY_STATUS = new Set([429, 502, 503, 504]);

/** Repeats a GET or HEAD up to `attempts` times, waiting as long as `Retry-After` says, else 200 ms, 400 ms, ... */
export function retrying(attempts = 3, inner: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const repeatable = ['GET', 'HEAD'].includes(init?.method ?? 'GET');
    for (let attempt = 1; ; attempt++) {
      const last = !repeatable || attempt >= attempts;
      let wait = 200 * 2 ** (attempt - 1);
      try {
        const response = await inner(input, init);
        if (last || !RETRY_STATUS.has(response.status)) return response;
        await response.body?.cancel();
        const seconds = Number(response.headers.get('retry-after') ?? NaN);
        if (Number.isFinite(seconds)) wait = Math.min(seconds * 1000, 30_000);
      } catch (err) {
        if (last || init?.signal?.aborted) throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  };
}
```

`createAppClient({ baseUrl, fetch: retrying() })` uses it. The signal of `init` covers all attempts together. To repeat a POST, send an `Idempotency-Key` that stays the same for every attempt ([Make a create route safe to retry](../http/recipes/07-make-create-safe-to-retry.md)). React Query and SWR repeat failed queries on their own: turn one of the two off.

## Calling an API without a manifest

The runtime works without the generator. `createClient<T>(definition, options)` takes a route table and the type you give it:

```ts sample
import { createClient, serializeQuery, type ClientDefinition } from '@spinajs/client/runtime';

interface Rate {
  currency: string;
  value: string;
}

interface RatesApi {
  rates: {
    find(currency: string, day?: string): Promise<Rate>;
    save(rate: Rate): Promise<void>;
  };
}

const definition: ClientDefinition = {
  rates: {
    find: {
      method: 'get',
      path: '/rates/{currency}',
      args: [
        { in: 'path', name: 'currency', shape: 'value' },
        { in: 'query', name: 'day', shape: 'value' },
      ],
    },
    save: { method: 'put', path: '/rates', args: [{ in: 'body', shape: 'whole' }], void: true },
  },
};

export const rates = createClient<RatesApi>(definition, { baseUrl: 'https://rates.example.com' });

export const historyUrl = `https://rates.example.com/history?${serializeQuery({ currency: ['EUR', 'USD'], from: new Date(0) })}`;
```

`serializeQuery(record)` writes a query string by the same rules, for a link the client does not call.

### Route definitions

`ClientDefinition` maps a controller key to its routes, and each `RouteDefinition` has:

| Member | Meaning |
| --- | --- |
| `method` | `get`, `post`, `put`, `patch`, `delete` or `head` |
| `path` | a template: `{name}` takes one segment, `{*name}` an array of segments joined with `/`, `[...]` is an optional group left out when a placeholder inside it has no value, and `\` escapes the next character |
| `args` | one `ArgWire` per positional argument (below); leave it out for a route without arguments |
| `void` | `true` when the reply has no body to read; the call resolves to `undefined` |
| `headerPage` | for an array with its paging data in headers: `{ kind: 'offset' }`, or `{ kind: 'cursor', param }` with the query parameter that carries the cursor in `Link` ([List replies](#list-replies)) |

`ArgWire` is `{ in, name?, shape, multiple? }`, the manifest's [`wire` binding](../manifest/01-manifest-format.md#controllers-and-routes) of the parameter. `in` is `path`, `query`, `header`, `cookie`, `body` or `multipart`. `shape` is one of:

| `shape` | Sent as |
| --- | --- |
| `value` | the argument as one string under `name`; in `multipart`, one form part, and a `Blob` or `File` is a file part |
| `json` | `JSON.stringify(argument)` under `name` |
| `whole` | the argument's own keys: flat query keys, path segments, headers or form parts; in the body, the argument is the body |
| `field` | `{ [name]: argument }`, merged with the other `field` arguments into one JSON body |

- With `multiple`, each item of a multipart array is one part under `name`.
- A `whole` multipart argument sends nested objects and arrays as `a[b]` and `a[0]` keys, which the server reads back with `qs`. `qs` turns an array of more than 20 items into an object.
- A body argument next to a multipart argument throws `TypeError`: the server reads no body from a multipart request.

## Related

- [Generator](generator.md), [Client models](models.md)
- [React hooks](hooks.md) and [Mocks](mocks.md)
- [Error handling on the server](../http/11-error-handling.md)
