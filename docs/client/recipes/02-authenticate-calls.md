# Authenticate calls with tokens or cookies

Send a bearer token or a session cookie with every call of the generated client, refresh an expired token once and retry, and call the API from a server on behalf of the browser's user.

## When to use

- The API checks a bearer token and the token can expire while the app runs.
- A browser app on another origin uses the API's session cookie.
- A server-rendered page or a backend-for-frontend calls the API with the visitor's credentials.

## What you need

- Packages: `@spinajs/client`
- A generated client; see [Generate a typed client](01-generate-a-typed-client.md). The samples below declare a one-route client by hand, so they stand alone. In the app, `createAppClient(options)` from `./generated/client.js` takes the same options as `createClient(definition, options)`.
- On the API: authentication, for example [`@spinajs/authn`](../../authn/recipes/README.md).

## Steps

1. Read the token in `headers`. The function runs before every request, so a token rotated by a login or a refresh is picked up without a new client. A route argument header of the same name wins over it.

2. Retry once after a refresh with a `fetch` wrapper. The client calls whatever `fetch` you pass; the wrapper sees the 401, refreshes, and repeats the request with the new token. Share one refresh between calls that fail at the same moment.

3. Handle a final 401 in `onProblem`. It runs with the problem document of every non-2xx reply the client sees, just before the call rejects, so it fits a global "sign out" without a `try` in every caller.

```ts sample
import { createClient, type ClientDefinition } from '@spinajs/client/runtime';

interface UserDto {
  id: number;
  email: string;
}

interface AppClient {
  users: { get(id: number): Promise<UserDto> };
}

const definition: ClientDefinition = {
  users: { get: { method: 'get', path: '/users/{id}', args: [{ in: 'path', name: 'id', shape: 'value' }] } },
};

interface TokenStore {
  access(): string;
  /** Exchanges the refresh token; rejects when the session is gone. */
  refresh(): Promise<string>;
}

declare const tokens: TokenStore;
declare function signOut(): void;

let refreshing: Promise<string> | undefined;

function refreshOnce(): Promise<string> {
  refreshing ??= tokens.refresh().finally(() => {
    refreshing = undefined;
  });
  return refreshing;
}

const refreshingFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  if (response.status !== 401) return response;

  const headers = new Headers(init?.headers);
  headers.set('authorization', `Bearer ${await refreshOnce()}`);
  return fetch(input, { ...init, headers });
};

export const api = createClient<AppClient>(definition, {
  baseUrl: 'https://api.example.com/api/v1',
  headers: () => ({ authorization: `Bearer ${tokens.access()}` }),
  fetch: refreshingFetch,
  onProblem: (problem) => {
    if (problem.status === 401) signOut();
  },
});

export async function currentUser(): Promise<UserDto> {
  return api.users.get(1);
}
```

4. For a cookie session in the browser, let the browser send its own cookies with `credentials: 'include'`. The API must list the frontend's origin twice: in CORS, so the browser lets the page read the reply, and in the CSRF guard, so POST, PUT, PATCH and DELETE pass.

```ts
const api = createAppClient({ baseUrl: 'https://api.example.com/api/v1', credentials: 'include' });
```

```ts
// API config
export default {
  http: {
    cors: { origins: ['https://app.example.com'] },
    csrf: { allowedOrigins: ['https://app.example.com'], ambientCookies: ['app_sid'] },
  },
};
```

5. On a server, create one client per incoming request and forward the visitor's credentials. Generate with `--server` to get `createServerAppClient` in `client.server.ts`; it copies `cookie` and `authorization` from `incoming` and refuses a relative `baseUrl`.

```ts
import express from 'express';
import { createServerAppClient } from './generated/client.server.js';

const app = express();

app.get('/profile', async (req, res) => {
  const api = createServerAppClient({ baseUrl: process.env.API_URL!, incoming: req.headers, redirect: 'error' });
  const user = await api.users.get(1);
  res.set('cache-control', 'private, no-store').send(renderProfile(user));
});
```

## How it works

- Before each call the client merges, in order: `accept`, the result of `headers()` (names lower-cased, values checked for CR, LF and non-Latin-1 characters), then header arguments of the route. Cookie arguments go into one `Cookie` header.
- `credentials` and whatever `init(route)` returns are passed to `fetch`; the client keeps `method`, `headers` and `body` for itself.
- `fetch` defaults to `globalThis.fetch`, looked up on every call, so a wrapper or a test double replaces it per client.
- A reply that is not 2xx becomes a `ProblemDetails`, goes to `onProblem`, and rejects the call as `ProblemError`.

Option reference: [`@spinajs/client` options](../calling-the-api.md#options). Server forwarding, its blocklist and Next.js: [Server rendering and prefetching](../ssr.md#the-server-client).

## Variations

- **Per-call timeout.** `init` runs before every request, so it can give each one a fresh signal: `init: (route) => ({ signal: AbortSignal.timeout(route.controller === 'reports' ? 60_000 : 10_000) })`. A timed-out call rejects with the `fetch` error, not `ProblemError`.
- **A header for one route.** A route parameter read with `@Header('x-tenant-id')` is a method argument of the client, so per-call headers need no option.
- **A service token for server-to-server calls.** `createServerAppClient({ baseUrl, headers: { authorization: serviceAuthorization } })` without `incoming`: nothing is forwarded, and the `headers` record is sent on every call.
- **Mutations from a server.** The CSRF guard checks a server call that carries the session cookie. Forward the browser's `Origin` too: `forward: [...DEFAULT_FORWARDED_HEADERS, 'origin']`, with the frontend's origin in `http.csrf.allowedOrigins`.
- **A hand-written server client.** `serverClientOptions({ baseUrl, incoming, forward })` from `@spinajs/client/runtime` turns the same options into `ClientOptions` for `createClient`.

## Pitfalls

- Browsers drop a `Cookie` header from `fetch` without an error. Route arguments read with `@Cookie()` work from Node only; in a browser use `credentials: 'include'`.
- A server client created at module scope sends the first visitor's cookie with everyone's calls. Create it per request, and keep pages rendered with forwarded credentials out of shared caches (`cache-control: private, no-store`).
- `forward` replaces the default list. Name `cookie` and `authorization` again when you add a header.
- The refresh wrapper must not call the refresh endpoint through the same wrapper, or a failing refresh loops on its own 401.
- `onProblem` does not swallow the error. The call still rejects after it returns.

## See also

- [`@spinajs/client` options](../calling-the-api.md#options)
- [Server rendering and prefetching](../ssr.md)
- [CORS](../../http/16-cors.md)
- [CSRF guard](../../http/23-csrf-guard.md)
- [Handle API errors and show them on forms](03-handle-api-errors.md)
