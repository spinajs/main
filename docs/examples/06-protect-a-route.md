# Protect a route

A route that runs only for a signed-in caller who holds a permission on the invoice in its path. Packages: `@spinajs/authn-http`, `@spinajs/authz-http`, `@spinajs/http`.

## The code

```ts sample title="src/controllers/invoices.ts"
import { Access, fromParam } from '@spinajs/authz-http';
import { BaseController, BasePath, Get, Ok, Param } from '@spinajs/http';

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Get(':id')
  @Access('invoice:read', { resource: fromParam('id', 'invoice') })
  public get(@Param() id: string) {
    return new Ok({ id, status: 'unpaid' });
  }
}
```

```ts sample title="src/index.ts"
import '@spinajs/authn-http';
import '@spinajs/authz-http';
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';

for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
  await bootstrapper.bootstrap();
}
await DI.resolve(Configuration);
await DI.resolve(fsService);
await DI.resolve(Controllers);
await (await DI.resolve(HttpServer)).start();
```

A caller without `invoice:read` on invoice 42 gets 403:

```json
{
  "error": "forbidden",
  "permission": "invoice:read",
  "resource": { "type": "invoice", "id": "42" },
  "reason": { "code": "no_access" },
  "message": "Access denied: invoice:read on invoice:42 (no_access)"
}
```

A request with no principal gets 401 `{ "error": "unauthenticated", "message": "this route needs a principal" }` before any permission is checked.

## What happens

1. Importing `@spinajs/authn-http` in the entry, before `Controllers` and `HttpServer` resolve, registers `AuthnMiddleware`. On every request it restores the session from its cookie or reads a bearer token, and leaves the principal, or `null`, in `req.storage.AuthnPrincipal`.
2. `PrincipalMiddleware` of `@spinajs/authz-http` copies that principal into the authorization principal.
3. `@Access` runs before the action. No principal, or an anonymous one, answers 401; no model runs.
4. `fromParam('id', 'invoice')` builds the resource `invoice:42` from the path. The engine checks `invoice:read` on it for the principal in the request's domain.
5. A denial throws `AccessDenied`, answered with the 403 body above. An allow runs `get()`.

## Next

- [Protecting routes](../authz-http/01-protecting-routes.md): `@Access` options, every answer and `@AllowAnonymous`.
- [Resource extractors](../authz-http/02-resource-extractors.md): resources from the body, the query or a loaded model.
- [Request authentication](../authn-http/01-request-authentication.md): sessions, tokens and the order of the middlewares.
- [REST controller](03-rest-controller.md): the same controller without a guard.
