# AUTHZ001

**Unscoped multi-row read of an access resource.** Severity: warning, an error from 5.0. Reported by: `spinajs doctor`. `spinajs build` records the finding in the manifest.

## What it finds

An entry point (a route, socket command or event, queue handler, schedule or CLI command) that reaches a multi-row read of an access-resource model without `.accessible()`, `.unscoped(reason)` or `runAs(SYSTEM, reason)`, across helpers and injected services.

## Why it matters

`@spinajs/authz-orm` never filters a query on its own: a select without `.accessible()` returns every matching row. The route's `@Access('invoice:read')` checks that the caller may read invoices, not which ones, so the Example returns the open invoices of every customer. Each file looks fine on its own; the build follows the call from the route into the service and reports the query where it stands. See [Authz flow findings](../authz-flow.md).

The message names the first entry point that reaches the query, the call path, and how many more entry points reach it. A single-row read (`first()`, `get`) is not reported.

## Example

```ts sample
// src/controllers/invoices.ts
import { Access } from '@spinajs/authz-http';
import { AccessResource } from '@spinajs/authz-orm';
import { Autoinject, Injectable } from '@spinajs/di';
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('invoices')
@AccessResource('invoice')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;
  public Status: string;
}

@Injectable()
export class InvoiceService {
  public async overdue() {
    return Invoice.where('Status', 'open');
  }
}

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Autoinject()
  protected Invoices: InvoiceService;

  @Get('overdue')
  @Access('invoice:read')
  public async overdue() {
    return new Ok(await this.Invoices.overdue());
  }
}
```

## Fix

Scope the query to the rows the caller may read:

```ts sample
// src/controllers/invoices.ts
import { Access } from '@spinajs/authz-http';
import { AccessResource } from '@spinajs/authz-orm';
import { Autoinject, Injectable } from '@spinajs/di';
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('invoices')
@AccessResource('invoice')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;
  public Status: string;
}

@Injectable()
export class InvoiceService {
  public async overdue() {
    return Invoice.where('Status', 'open').accessible('invoice:read');
  }
}

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Autoinject()
  protected Invoices: InvoiceService;

  @Get('overdue')
  @Access('invoice:read')
  public async overdue() {
    return new Ok(await this.Invoices.overdue());
  }
}
```

`.accessible()` needs the permission declared with `list: true`; without it the query throws `AuthzConfigError`. `@AccessResource` registers `invoice:read` without it, and the declaration is merged onto that one:

```ts sample
// src/config/invoices.ts
export default { authz: { permissions: { 'invoice:read': { list: true } } } };
```

When every row is meant, say so where the query is:

- `.unscoped('<reason>')` runs it unfiltered and writes an `unscoped` audit entry;
- `authz().runAs(SYSTEM, '<reason>', async () => ...)` runs the callback as `SYSTEM`. The reason must be a string literal ([AUTHZ006](AUTHZ006.md)).

> [!WARNING]
> `// spinajs-authz-ignore AUTHZ001: <reason>` on the query's line, or on the line above it, only hides the finding from `spinajs doctor`. The query still returns every row. Use it for a read the build cannot see is safe, never to silence a real one.

## Output

```text
warning AUTHZ001 src/controllers/invoices.ts:18:12  route GET /invoices/overdue reaches an unscoped multi-row read of access resource 'invoice' (Invoice); path: InvoicesController.overdue -> InvoiceService.overdue (injected)
```

## Related

- [Authz flow findings](../authz-flow.md): what the build follows and what it counts.
- [Access lists](../../authz-orm/01-access-lists.md): `.accessible()` and `.unscoped()`.
- [All diagnostic codes](README.md).
