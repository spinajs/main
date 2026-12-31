# CACHE002

**Reply redacted per caller, kept for more callers.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

A route whose reply `@Access(…, { fields })` redacts, on the route or on its class, and that is cached for more than the caller who asked. That is one of:

- `CacheControl` with `public: true`;
- `@ResponseCache` with `scope: 'tenant'` or `'shared'`;
- either of them with arguments that are not literals, so the build cannot tell.

`NoStore` on the route or on the class turns the `CacheControl` cases off.

## Why it matters

`fields` removes the members the caller may not see. A shared copy of that reply holds the fields of whoever asked first, and the next caller gets them too. For `@ResponseCache` with a `tenant` or `shared` scope, the application refuses the route when it starts.

## Example

```ts sample
// src/controllers/invoices.ts
import { Access } from '@spinajs/authz-http';
import { BaseController, BasePath, CacheControl, Get, Middleware, Ok } from '@spinajs/http';

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Get('summary')
  @Access('invoice:read', { fields: 'filter' })
  @Middleware(CacheControl, 300, { public: true })
  public summary() {
    return new Ok({ Number: 'F/1', Margin: 12 });
  }
}
```

## Fix

Keep the reply per caller. For `CacheControl` that is `private: true`, for `@ResponseCache` the default scope `'principal'`:

```ts sample
// src/controllers/invoices.ts
import { Access } from '@spinajs/authz-http';
import { BaseController, BasePath, CacheControl, Get, Middleware, Ok } from '@spinajs/http';

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Get('summary')
  @Access('invoice:read', { fields: 'filter' })
  @Middleware(CacheControl, 300, { private: true })
  public summary() {
    return new Ok({ Number: 'F/1', Margin: 12 });
  }
}
```

## Output

```text
warning CACHE002 src/controllers/invoices.ts:6:3  InvoicesController.summary redacts its reply per caller (@Access(…, { fields })) and CacheControl declares public: true, so a shared cache may keep it: one caller's fields would reach another. Keep it per caller: private: true, or the default scope 'principal'.
```

## Related

- [CACHE004](CACHE004.md): a public reply on a guarded route that names no `vary`.
- [`@ResponseCache`](../../cache-http/README.md): scopes and the key.
- [All diagnostic codes](README.md).
