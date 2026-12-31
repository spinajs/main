# AUTHZ002

**Unscoped update or delete of an access resource.** Severity: warning, an error from 5.0. Reported by: `spinajs doctor`. `spinajs build` records the finding in the manifest.

## What it finds

An entry point that reaches an `update` or `delete` builder of an access-resource model without `.accessible()`, `.unscoped(reason)` or `runAs(SYSTEM, reason)`.

## Why it matters

The route checks that the caller may update orders, then the statement changes the matching rows of every customer. `.accessible(permission)` limits an `update` or `delete` to the rows the caller holds the permission on. Writes through a model instance (`order.update()`) have no builder and are not reported. See [Authz flow findings](../authz-flow.md).

## Example

```ts sample
// src/controllers/orders.ts
import { Access } from '@spinajs/authz-http';
import { AccessResource } from '@spinajs/authz-orm';
import { BaseController, BasePath, Ok, Post } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('orders')
@AccessResource('order')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;
  public Status: string;
}

@BasePath('orders')
export class OrdersController extends BaseController {
  @Post('archive')
  @Access('order:update')
  public async archive() {
    await Order.update({ Status: 'archived' }).where('Status', 'closed');
    return new Ok();
  }
}
```

## Fix

Scope the statement:

```ts sample
// src/controllers/orders.ts
import { Access } from '@spinajs/authz-http';
import { AccessResource } from '@spinajs/authz-orm';
import { BaseController, BasePath, Ok, Post } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('orders')
@AccessResource('order')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;
  public Status: string;
}

@BasePath('orders')
export class OrdersController extends BaseController {
  @Post('archive')
  @Access('order:update')
  public async archive() {
    await Order.update({ Status: 'archived' }).where('Status', 'closed').accessible('order:update');
    return new Ok();
  }
}
```

`.accessible()` needs the permission declared with `list: true`; without it the query throws `AuthzConfigError`. `@AccessResource` registers `order:update` without it, and the declaration is merged onto that one:

```ts sample
// src/config/orders.ts
export default { authz: { permissions: { 'order:update': { list: true } } } };
```

A statement meant for every row takes `.unscoped('<reason>')` or runs inside `authz().runAs(SYSTEM, '<reason>', ...)`. An ignore comment (`// spinajs-authz-ignore AUTHZ002: <reason>`) only hides the finding; the statement still changes every matching row.

## Output

```text
warning AUTHZ002 src/controllers/orders.ts:19:11  route POST /orders/archive reaches an unscoped update of access resource 'order' (Order); path: OrdersController.archive
```

## Related

- [AUTHZ001](AUTHZ001.md): the same for a multi-row read.
- [Authz flow findings](../authz-flow.md).
- [All diagnostic codes](README.md).
