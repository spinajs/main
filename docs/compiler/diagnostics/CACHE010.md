# CACHE010

**Cached reply that holds a read filtered per principal.** Severity: warning. Reported by: `spinajs build`, `spinajs doctor`.

## What it finds

A route with `@ResponseCache`, of any scope, whose action reaches a read filtered by `.accessible()`. The build follows calls into helpers and injected services, as it does for [AUTHZ001](AUTHZ001.md), and the message prints the path.

## Why it matters

What the caller may read can change while the stored reply lives:

- without `@spinajs/cache-http/orm`, the reply outlives a permission change by up to its `ttl` plus `swr`. With scope `'tenant'` or `'shared'` the first caller's rows reach every caller of that scope;
- with `@spinajs/cache-http/orm` imported, nothing is kept for such a request, so the decorator does nothing.

## Example

```ts sample
// src/controllers/invoices.ts
import { Access } from '@spinajs/authz-http';
import { AccessResource } from '@spinajs/authz-orm';
import { ResponseCache } from '@spinajs/cache-http';
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('invoices')
@AccessResource('invoice')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;
}

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Get()
  @Access('invoice:read')
  @ResponseCache({ ttl: '1m' })
  public async list() {
    return new Ok(await Invoice.query().accessible('invoice:read'));
  }
}
```

## Fix

Remove `@ResponseCache` from the route:

```ts sample
// src/controllers/invoices.ts
import { Access } from '@spinajs/authz-http';
import { AccessResource } from '@spinajs/authz-orm';
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('invoices')
@AccessResource('invoice')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;
}

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Get()
  @Access('invoice:read')
  public async list() {
    return new Ok(await Invoice.query().accessible('invoice:read'));
  }
}
```

`import '@spinajs/cache-http/orm'` in the entry file of the app also makes the route safe. The warning stays, because the decorator then has no effect.

## Output

```text
warning CACHE010 src/controllers/invoices.ts:16:3  InvoicesController.list is cached by @ResponseCache (scope 'principal') but reaches a read filtered per principal by .accessible() (Invoice); path: InvoicesController.list. With @spinajs/cache-http/orm imported, the response cache keeps nothing for such a request (no stored reply, no 304 before the action), with any scope and also with named tags, and logs one warning per route. Without that import the reply is kept and outlives a permission change by up to its ttl + swr: import '@spinajs/cache-http/orm' in the app entry (safe, but this warning stays), or remove @ResponseCache from the route.
```

`spinajs build` prints the same finding in its own format.

## Related

- [Limits of the cache rules](../12-cache-rules.md#cache010): reads and routes the build does not see.
- [Tags and validators](../../cache-http/01-tags-and-validators.md): what `@spinajs/cache-http/orm` adds.
- [All diagnostic codes](README.md).
