# Fetch and change data from React

Generate one typed React hook per route for React Query or SWR: a query hook for each GET, a mutation hook for every other method, shared cache keys, and mutations that refresh the lists they change.

## When to use

- A React app reads and writes the API and you want cached, typed hooks without writing a query function or a key per route.
- A list must refresh after a create or delete, and paged lists should load more on scroll.

## What you need

- Packages: `@spinajs/client`, and `@tanstack/react-query` 5 or `swr` 2.2 or later in the frontend.
- A generated client; see [Generate a typed client](01-generate-a-typed-client.md).

## Steps

1. Generate the client with hooks. With React Query this writes `client.keys.ts`, `client.react.ts`, `client.queries.ts` and `client.react-query.ts` next to `client.ts`.

```bash
spinajs generate:client --out ../web/src/generated/client.ts --hooks react-query
```

2. Create the client once and put it above the query library's provider. Every hook reads it with `useAppClient()`.

```tsx
'use client';
import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createAppClient } from './generated/client.js';
import { AppClientProvider } from './generated/client.react.js';

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => createAppClient({ baseUrl: 'https://api.example.com/api/v1', credentials: 'include' }));
  const [queryClient] = useState(() => new QueryClient());
  return (
    <AppClientProvider client={client}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </AppClientProvider>
  );
}
```

3. Read with the query hook and write with the mutation hook. Variables are one object keyed by argument name. After a successful create, the hook refreshes every query of the `users` controller and stays pending until the refetch is done, so the list already shows the new user when the mutation settles.

```tsx
'use client';
import { ProblemError, applyProblem } from '@spinajs/client/runtime';
import { useForm } from 'react-hook-form';
import type { CreateUserDto } from './generated/client.js';
import { useUsersCreate, useUsersGet, useUsersList } from './generated/client.react-query.js';

export function UserCard({ id }: { id: number }) {
  const user = useUsersGet({ id }); // UseQueryResult<UserDto, AppClientError>
  if (user.error instanceof ProblemError && user.error.status === 404) return <p>No such user.</p>;
  return <p>{user.data?.name ?? user.data?.email}</p>;
}

export function Users() {
  const list = useUsersList({ query: { page: 1, perPage: 20 } });
  const form = useForm<CreateUserDto>();
  const create = useUsersCreate({ onError: (e) => applyProblem(e, form.setError) });

  return (
    <>
      <ul>{list.data?.map((u) => <li key={u.id}>{u.email}</li>)}</ul>
      <form onSubmit={form.handleSubmit((body) => create.mutate({ body }))}>
        <input {...form.register('email')} />
        <button disabled={create.isPending}>Add</button>
      </form>
    </>
  );
}
```

4. Give React Query the error type once, so `error` is `ProblemError | Error` everywhere instead of `Error`. The generator leaves `Register` alone, because augmenting it would replace the app's own.

```ts sample
import '@tanstack/react-query';
import type { ProblemError } from '@spinajs/client/runtime';

declare module '@tanstack/react-query' {
  interface Register {
    defaultError: ProblemError | Error;
  }
}
```

## How it works

- `client.keys.ts` holds `appKeys`: `appKeys.users.all` is `['spinajs', 'users']`, `appKeys.users.get({ id: 7 })` is `['spinajs', 'users', 'get', { id: 7 }]`. Both libraries match keys by prefix, so a controller's `all` key covers every query of that controller.
- A query hook runs `appQueries.<controller>.<handler>(client, vars)` from `client.queries.ts`; the hooks file only adds `useAppClient()` and the library's hook.
- A mutation hook calls the client method and, on success, invalidates `appKeys.<controller>.all` unless you pass `invalidate`.
- `client.queries.ts` and `client.keys.ts` import no React, so Server Components and loaders can prefetch with them.

Keys, invalidation rules, empty replies and SWR specifics: [Hooks](../hooks.md).

## Variations

- **Refresh other controllers.** `useUsersCreate({ invalidate: [appKeys.users.all, appKeys.teams.all] })` replaces the default; `invalidate: false` refreshes nothing.
- **Infinite lists.** A GET that returns `Page<T>` or `CursorPage<T>`, or is marked `@Paged()`, and takes a page parameter also gets `useUsersListInfinite(vars)`; `fetchNextPage()` stops at `total` or at `next: null`. See [Infinite queries](../hooks.md#infinite-queries).
- **Pick a field.** Spread the query options and add `select`: `useQuery({ ...appQueries.users.get(useAppClient(), { id }), select: (u) => u.email })`. The cache keeps the full reply.
- **SWR.** `--hooks swr` writes `client.swr.ts` with the same hook names; pass `null` as the variables to fetch nothing.
- **Server rendering.** `--server` adds `createServerAppClient`; prefetch with `appQueries` on the server and hydrate the cache. `--next` adds Next.js cache tags and `revalidateController`. See [Server rendering and prefetching](../ssr.md).
- **Persisted cache.** Use `clientShapeHash` from `client.keys.ts` as the `buster` of a persisted query cache, so data stored under an older shape of the API is dropped.
- **Turbopack.** The generated files import each other as `./client.js` by default; `--import-extension none` writes `./client`, which bundlers such as Turbopack resolve.

## Pitfalls

- Never import `client.react-query.ts` or `client.swr.ts` in a Server Component: they start with `'use client'`, so the server gets client references instead of functions. Import `client.queries.ts` and `client.keys.ts` there.
- React Query and SWR keep separate caches. An app that uses both must invalidate both itself.
- A GET answered with 204 resolves to `null`, whatever its declared type. Null-check `data` for routes that can answer empty.
- A hook used outside `AppClientProvider` throws. Tests of a component need the provider too; [Test code that calls the API](05-test-without-a-server.md) gives it a fake client.

## See also

- [Hooks](../hooks.md)
- [Server rendering and prefetching](../ssr.md)
- [Handle API errors and show them on forms](03-handle-api-errors.md)
- [Paginated replies](../../http/10-responses.md#paginated-replies)
