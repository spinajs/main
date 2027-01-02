# Test code that calls the API without a server

Test services, components and stories that use the generated client without starting the API: swap `fetch` for a double, use a typed fake client with mock data generated from the server's schemas, or answer every route with MSW handlers.

## When to use

- A unit test should check what your code sends and how it reacts to a reply or a problem.
- A component test or a Storybook story needs realistic data that passes the server's validation.
- An end-to-end-style frontend test should run against a fake API at the network level.

## What you need

- Packages: `@spinajs/client`; `msw` 3 for the network-level handlers.
- A generated client; see [Generate a typed client](01-generate-a-typed-client.md). Generate the mocks with it:

```bash
spinajs generate:client --out src/generated/client.ts --hooks react-query --mocks --msw
```

## Steps

1. Pass a `fetch` double to check the request the client builds and the way your code handles a reply. The client calls the `fetch` of its options, so no global needs patching. The sample declares a two-route client by hand to stand alone; `createAppClient({ baseUrl, fetch })` takes the same options.

```ts sample
import assert from 'node:assert/strict';
import { createClient, ProblemError, type ClientDefinition } from '@spinajs/client/runtime';

interface UserDto {
  id: number;
  email: string;
}

interface AppClient {
  users: {
    get(id: number): Promise<UserDto>;
    create(body: { email: string }): Promise<UserDto>;
  };
}

const definition: ClientDefinition = {
  users: {
    get: { method: 'get', path: '/users/{id}', args: [{ in: 'path', name: 'id', shape: 'value' }] },
    create: { method: 'post', path: '/users/create', args: [{ in: 'body', shape: 'whole' }] },
  },
};

const sent: Array<{ url: string; method: string | undefined; body: unknown }> = [];

const fakeFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  sent.push({ url, method: init?.method, body: init?.body });
  if (url.endsWith('/users/99')) {
    return Response.json({ title: 'Not Found', status: 404, detail: 'user 99' }, { status: 404, headers: { 'content-type': 'application/problem+json' } });
  }
  return Response.json({ id: 7, email: 'ada@example.com' });
};

export async function testUsersClient(): Promise<void> {
  const api = createClient<AppClient>(definition, { baseUrl: 'http://api.test/api/v1', fetch: fakeFetch });

  await api.users.create({ email: 'ada@example.com' });
  assert.deepEqual(sent[0], { url: 'http://api.test/api/v1/users/create', method: 'POST', body: '{"email":"ada@example.com"}' });

  await assert.rejects(api.users.get(99), (err: unknown) => err instanceof ProblemError && err.status === 404 && err.problem.detail === 'user 99');
}
```

2. Replace the whole client with `createMockAppClient` from `client.mocks.ts`. It is typed `AppClient`, so it fits wherever the app expects the real one, the hooks provider included. Implement the routes the test needs; `mock<Dto>()` builds data from the same JSON Schema the server validates with.

```tsx
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppClientProvider } from './generated/client.react.js';
import { createMockAppClient, mockUserDto } from './generated/client.mocks.js';
import { UserCard } from './user-card.js';

it('shows the user name', async () => {
  const client = createMockAppClient({ users: { get: async (id) => mockUserDto({ id, name: 'Ada' }) } });

  render(
    <AppClientProvider client={client}>
      <QueryClientProvider client={new QueryClient()}>
        <UserCard id={7} />
      </QueryClientProvider>
    </AppClientProvider>,
  );

  expect(await screen.findByText('Ada')).toBeTruthy();
});
```

   A route the test did not implement rejects with `MockNotImplemented`, naming it. For a story that should render whatever it calls, pass `{ fallback: 'mock' }`: every missing route resolves to mock data of its reply type.

3. Answer at the network level with the MSW handlers of `client.msw.ts`. Each route gets a handler that replies with the mock data; an override is typed by the route's reply, so a wrong shape fails `tsc`.

```ts
import { HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { createAppHandlers } from './generated/client.msw.js';

const server = setupServer(
  ...createAppHandlers('http://api.test/api/v1', {
    users: { get: ({ params }) => HttpResponse.json({ id: Number(params.id), email: 'ada@example.com' }) },
  }),
);

before(() => server.listen());
afterEach(() => server.resetHandlers());
after(() => server.close());
```

## How it works

- `client.mocks.ts` holds the reply schemas of the manifest and one `mock<Dto>(overrides?, options?)` per schema. The same seed, schema and overrides always give the same value, so snapshots stay stable.
- `createMockAppClient(impl, { fallback, seed })` calls the method in `impl`, or rejects with `MockNotImplemented`, or with `fallback: 'mock'` samples the reply schema.
- `createAppHandlers(baseUrl, overrides?)` returns one MSW `RequestHandler` per route, its path translated from Express 5 syntax. A route with no reply answers 204.
- Only `client.msw.ts` imports `client.mocks.ts`, and no other generated file imports either, so mock data stays out of production bundles.

Options, supported schema keywords and MSW path rules: [Mocks](../mocks.md).

## Variations

- **Pages.** `mockPage((i) => mockUserDto({}, { seed: i + 1 }), { total: 45, page: 3, pageSize: 20 })` builds the third page of a `Page<T>` reply; `mockCursorPage` does the same for `CursorPage<T>`. They fit a [`@Paged()` list](../calling-the-api.md#list-replies) too; an MSW override sends the page with [`pageReply`](../mocks.md#msw-handlers).
- **Every optional field.** `mockUserDto({}, { optional: 'all' })` writes every optional property, for a story that shows the full layout.
- **Realistic strings.** `{ formats: { email: () => faker.internet.email() } }` samples a format with your own generator; a value that fails the format throws `MockError`.
- **Problem replies.** To test how code reacts to a refusal, let the `fetch` double of step 1 answer a problem document with an error status, or make a `createMockAppClient` method throw `new ProblemError({ type: 'about:blank', title: 'Conflict', status: 409, code: 'stock.insufficient' }, 409)`.
- **The real server.** To test the API itself, start it with [`@spinajs/testing`](../../testing/recipes/README.md) and point the client's `baseUrl` at it.

## Pitfalls

- Some schemas cannot be mocked faithfully (`not`, `if`/`then`, `$data`, a regex outside the supported subset). Their mock throws `MockUnsupported` and the generator prints `MOCK001` with the schema and pointer. Override those routes or pass the value yourself.
- `overrides` are not validated. A test that overrides a field with a value the server would refuse proves nothing about the server.
- MSW matches paths case-sensitively and uses the first matching handler. Keep the `baseUrl` of the handlers equal to the client's, prefix included.
- Import `client.mocks.ts` and `client.msw.ts` from tests and stories only.

## See also

- [Mocks](../mocks.md)
- [Fetch and change data from React](04-fetch-data-in-react.md)
- [Handle API errors and show them on forms](03-handle-api-errors.md)
- [`@spinajs/testing` recipes](../../testing/recipes/README.md)
