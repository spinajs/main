# HTTP004

**Shadowed route.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

A route that an earlier parameterised route of the same controller and method shadows: `@Get(':id')` declared before `@Get('slash')` takes `/users/slash`. An earlier GET route also takes a later HEAD route it matches, the same path included, since Express answers HEAD with GET. Only routes of one controller are compared: across controllers the order is the DI registration order, which the manifest does not record.

## Why it matters

Express tries the routes of a controller in declaration order. `:id` matches any segment, `summary` included, so the later action never runs and the earlier one receives `id = 'summary'`.

## Example

```ts sample
// src/controllers/orders.ts
import { BaseController, BasePath, Get, Ok, Param, Public } from '@spinajs/http';

@BasePath('orders')
@Public('demo API')
export class OrdersController extends BaseController {
  @Get(':id')
  public get(@Param() id: string) {
    return new Ok({ id });
  }

  @Get('summary')
  public summary() {
    return new Ok({ count: 0 });
  }
}
```

## Fix

Declare the literal route first:

```ts sample
// src/controllers/orders.ts
import { BaseController, BasePath, Get, Ok, Param, Public } from '@spinajs/http';

@BasePath('orders')
@Public('demo API')
export class OrdersController extends BaseController {
  @Get('summary')
  public summary() {
    return new Ok({ count: 0 });
  }

  @Get(':id')
  public get(@Param() id: string) {
    return new Ok({ id });
  }
}
```

## Output

```text
warning HTTP004  src/controllers/orders.ts:11:3  OrdersController.summary (GET /orders/summary) is never reached: OrdersController.get (/orders/:id) is declared first and matches the same requests. Declare OrdersController.summary first.
```

## Related

- [HTTP001](HTTP001.md): two routes with the same method and path.
- [Controllers and routing](../../http/02-controllers-and-routing.md).
- [All diagnostic codes](README.md).
