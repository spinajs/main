# HTTP002

**Route without a guard.** Severity: error. Reported by: `spinajs doctor`.

## What it finds

A route with no `@Access`, `@Policy`, `@AllowAnonymous` or `@Public` on it or on its class.

## Why it matters

A route with no policy runs for every request: the policy gate lets it through when no scope has a policy left. Usually the guard was forgotten. See [Policies](../../http/13-policies.md).

The rule reads the routes a controller inherits, as the runtime serves them. A subclass of a guard-less base, such as `UploadController`, fails HTTP002 unless the subclass has `@Access`, `@Policy`, `@AllowAnonymous` or `@Public`; the finding points at the subclass and names the base.

## Example

```ts sample
// src/controllers/notes.ts
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';

@BasePath('notes')
export class NotesController extends BaseController {
  @Get()
  public list() {
    return new Ok<string[]>([]);
  }
}
```

## Fix

Guard the route or its controller:

```ts sample
// src/controllers/notes.ts
import { Authenticated } from '@spinajs/authn-http';
import { BaseController, BasePath, Get, Ok, Policy } from '@spinajs/http';

@BasePath('notes')
@Policy(Authenticated)
export class NotesController extends BaseController {
  @Get()
  public list() {
    return new Ok<string[]>([]);
  }
}
```

When the route is open on purpose (a login, a health check, a webhook), say so and why with `@Public('reason')` instead. `@Public` adds no check at run time.

A decorator of your own that returns `Policy(…)` is not read as a guard. Write `@Policy(YourPolicy, …)` on the route.

## Output

```text
error   HTTP002  src/controllers/notes.ts:5:3  NotesController.list is a route with no @Access, @Policy, @AllowAnonymous or @Public on it or on its class.
```

## Related

- [`@Public(reason)`](../../http/13-policies.md#publicreason-a-route-that-is-open-on-purpose).
- [HTTP006](HTTP006.md): `@Public` next to a guard.
- [All diagnostic codes](README.md).
