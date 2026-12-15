# Handle API errors and show them on forms

Turn the API's `application/problem+json` answers into decisions in the caller: branch on the status or on a stable error code, put validation errors next to the form fields they belong to, and keep network failures apart from refusals.

## When to use

- The API refuses things with coded errors (`stock.insufficient`) and the UI reacts differently to each.
- A form posts to a validated route and should show the server's 400 per field.
- You want replies checked against the server's schemas before your code reads them.

## What you need

- Packages: `@spinajs/client`
- A generated client; see [Generate a typed client](01-generate-a-typed-client.md).
- An API that answers problem documents; see [Return consistent API errors](../../http/recipes/02-return-consistent-errors.md).

## Steps

1. Catch `ProblemError` and branch on `status` or `problem.code`. Everything else that rejects is not an answer of the API: `fetch` throws `TypeError` when the network fails, and a 2xx reply with broken JSON throws `SyntaxError`.

```ts sample
import { ProblemError, type ProblemDetails } from '@spinajs/client/runtime';

interface CheckoutClient {
  carts: { checkout(id: number, body: { items: Array<{ sku: string; quantity: number }> }): Promise<{ cart: number; status: string }> };
}

type Outcome = { kind: 'paid' } | { kind: 'empty' } | { kind: 'out-of-stock'; message: string } | { kind: 'retry'; reason: string };

export async function checkout(api: CheckoutClient, cart: number, items: Array<{ sku: string; quantity: number }>): Promise<Outcome> {
  try {
    await api.carts.checkout(cart, { items });
    return { kind: 'paid' };
  } catch (err) {
    if (!(err instanceof ProblemError)) {
      return { kind: 'retry', reason: 'network' };
    }
    const problem: ProblemDetails = err.problem;
    switch (problem.code) {
      case 'cart.empty':
        return { kind: 'empty' };
      case 'stock.insufficient':
        return { kind: 'out-of-stock', message: problem.detail ?? problem.title };
    }
    if (err.status >= 500) return { kind: 'retry', reason: problem.title };
    throw err;
  }
}
```

   `err.message` reads `409 Api Exception: Some items are out of stock`: the status, the `title` and the `detail`.

2. Map a validation 400 onto form fields with `applyProblem`. It reads the Ajv errors in `problem.errors`, names each field by its path (`address.city`, `items.0.qty`) and calls `setError` with the first message per field. It returns `false` when the error carries no field errors, so a toast can take the rest.

```tsx
import { useForm } from 'react-hook-form';
import { applyProblem } from '@spinajs/client/runtime';
import { createAppClient, type CreateUserDto } from './generated/client.js';

const api = createAppClient({ baseUrl: '/api/v1' });

export function NewUserForm() {
  const form = useForm<CreateUserDto>();
  const submit = form.handleSubmit(async (values) => {
    try {
      await api.users.create(values);
    } catch (err) {
      applyProblem(err, form.setError) || toast.error('Could not save the user');
    }
  });
  return <form onSubmit={submit}>{/* inputs, form.formState.errors.email?.message, ... */}</form>;
}
```

3. Give the messages your own words, or list every message per field. The server's manifest-derived checks send a keyword and its params, not text; `applyProblem` asks `messages` first, then uses a message the server sent, then a short English default (`is required`, `must be at most 120 characters`).

```ts sample
import { problemFieldErrors, type ProblemDetails } from '@spinajs/client/runtime';

const problem: ProblemDetails = {
  type: 'about:blank',
  title: 'Validation Failed',
  status: 400,
  errors: [
    { instancePath: '', keyword: 'required', params: { missingProperty: 'email' } },
    { instancePath: '/name', keyword: 'maxLength', params: { limit: 120 } },
  ],
};

const fields = problemFieldErrors(problem, {
  messages: ({ keyword }) => (keyword === 'required' ? 'Fill this in' : undefined),
});
// { email: [{ keyword: 'required', message: 'Fill this in' }],
//   name: [{ keyword: 'maxLength', message: 'must be at most 120 characters' }] }
console.log(fields);
```

4. Log or count every problem in one place with `onProblem`. It runs before the call rejects and does not swallow the error.

```ts
const api = createAppClient({
  baseUrl: '/api/v1',
  onProblem: (problem) => telemetry.count('api.problem', { status: problem.status, code: problem.code ?? 'none' }),
});
```

## How it works

- A non-2xx reply is read as text. When it is JSON, the client keeps only the RFC 9457 members (`type`, `title`, `status`, `detail`, `instance`) and the `code` and `errors` extensions, each only when it has the right type. A missing `type` is `about:blank`, a missing `title` the status text; a body that is not JSON becomes `detail`.
- `ProblemError` carries that `problem` and the HTTP `status`. `ProblemDetails` is a structural copy of the type in `@spinajs/http`, so a browser bundle does not pull in the server package.
- The server validates each argument on its own. Its errors carry `in` and `name`, and `applyProblem` prefixes the field with `name`, so `@Body() second` with a wrong `count` sets `second.count`.

Full mapping rules: [Reply parsing and form errors](../reply-parsing-and-forms.md). How the server builds the body: [Error handling](../../http/11-error-handling.md#problem-bodies).

## Variations

- **Check replies too.** Generate with `--zod --zod-replies` and pass `parseReply: zodReplies()` from `client.zod.ts`. A reply that breaks the server's own promises (a missing required field, a wrong type) rejects with a `ZodError`; a new field the frontend does not know yet is stripped, not refused. See [Reply parsing](../reply-parsing-and-forms.md#reply-parsing).
- **Validate before sending.** The same `client.zod.ts` holds `routeSchemas`, as strict as the server: `useForm({ resolver: zodResolver(routeSchemas.users.create.body) })` shows most errors without a round trip, and `applyProblem` covers the rest.
- **With the generated hooks.** A query's `error` and a mutation's rejection are `AppClientError` (`ProblemError | Error`); `useUsersCreate({ onError: (e) => applyProblem(e, form.setError) })`. See [Fetch and change data from React](04-fetch-data-in-react.md).
- **Two copies of the package.** `applyProblem` matches the error by shape, so it works when `instanceof ProblemError` fails across two installed copies of `@spinajs/client`.

## Pitfalls

- Extension members other than `code` and `errors` are dropped. The `details` of a `CodedHttpException` and the fields listed in `problemFields` do not reach `ProblemError`. Put what the client branches on into `code`.
- Refusals made before routing keep their own fixed bodies. The CSRF guard's 403 is `{ "error": { "code": "E_CSRF_ORIGIN", ... } }`, so `problem.code` is empty and `title` is the status text. Branch on `status` for those.
- A timed-out or aborted call rejects with the `fetch` error, not `ProblemError`. Check for `ProblemError` first and treat the rest as "no answer".
- `parseReply` errors are not problems: `onProblem` is not called for them.
- In production a 500 carries `Internal server error` as `detail` and no `code`. Do not show `detail` of a 5xx as if it explained the failure.

## See also

- [Reply parsing and form errors](../reply-parsing-and-forms.md)
- [zod schemas](../zod.md)
- [Return consistent API errors](../../http/recipes/02-return-consistent-errors.md)
- [Error handling](../../http/11-error-handling.md)
- [Authenticate calls with tokens or cookies](02-authenticate-calls.md)
