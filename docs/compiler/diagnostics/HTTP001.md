# HTTP001

**Duplicate route.** Severity: error. Reported by: `spinajs doctor`.

## What it finds

Two routes with the same method and path, compared as Express does: case-insensitive, parameter names and trailing slashes ignored (`/users/:id` and `/Users/:userId` clash).

## Why it matters

Express answers a request with the first route that matches it. Across controllers that order is the order in which the container registers them, which neither the code nor the manifest shows, so one of the two actions never runs and nothing says which. See [Controllers and routing](../../http/02-controllers-and-routing.md).

A controller that a subclass replaces with an unconditional `DI.register(Sub).as(Base)` is skipped, as the runtime mounts only the subclass.

## Example

```ts sample
// src/controllers/users.ts
import { BaseController, BasePath, Get, Ok, Param, Public } from '@spinajs/http';

@BasePath('users')
@Public('demo API')
export class UsersController extends BaseController {
  @Get(':id')
  public get(@Param() id: number) {
    return new Ok({ id });
  }
}

@BasePath('users')
@Public('demo API')
export class AccountsController extends BaseController {
  @Get(':userId')
  public find(@Param() userId: number) {
    return new Ok({ userId });
  }
}
```

## Fix

Give one of the controllers its own base path, or merge the two actions:

```ts sample
// src/controllers/users.ts
import { BaseController, BasePath, Get, Ok, Param, Public } from '@spinajs/http';

@BasePath('users')
@Public('demo API')
export class UsersController extends BaseController {
  @Get(':id')
  public get(@Param() id: number) {
    return new Ok({ id });
  }
}

@BasePath('accounts')
@Public('demo API')
export class AccountsController extends BaseController {
  @Get(':userId')
  public find(@Param() userId: number) {
    return new Ok({ userId });
  }
}
```

## Output

```text
error   HTTP001  src/controllers/users.ts:15:3  Duplicate route GET /users/:id: UsersController.get and AccountsController.find (as /users/:userId)
```

## Related

- [HTTP004](HTTP004.md): a route an earlier route of the same controller shadows.
- [Controller discovery](../../http/03-controller-discovery.md): replacing a package controller.
- [All diagnostic codes](README.md).
