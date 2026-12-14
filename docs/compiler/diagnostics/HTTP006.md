# HTTP006

**`@Public` next to a guard.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

A route marked `@Public` that also has `@Access` or `@Policy` on it or on its class, or a controller marked `@Public` with a class-level one: the guard still runs, so the marker is wrong.

## Why it matters

`@Public('why')` is metadata only: it adds no policy and removes none. The route still answers 401 or 403 to a caller the guard refuses, while the manifest and the OpenAPI document call it open on purpose. Either the marker or the guard is a mistake. See [`@Public(reason)`](../../http/13-policies.md#publicreason-a-route-that-is-open-on-purpose).

A class-level `@Public` with a guard on one of its routes is not reported: the route's guard wins.

## Example

```ts sample
// src/controllers/status.ts
import { BaseController, BasePath, BasePolicy, Get, Ok, Policy, Public } from '@spinajs/http';

export class SessionPolicy extends BasePolicy {
  public isEnabled() {
    return true;
  }

  public async execute() {}
}

@BasePath('status')
@Policy(SessionPolicy)
export class StatusController extends BaseController {
  @Get()
  @Public('load balancer probe')
  public ping() {
    return new Ok({ ok: true });
  }
}
```

## Fix

Keep the guard where it applies. Here the controller is open and one route is guarded:

```ts sample
// src/controllers/status.ts
import { BaseController, BasePath, BasePolicy, Get, Ok, Policy, Public } from '@spinajs/http';

export class SessionPolicy extends BasePolicy {
  public isEnabled() {
    return true;
  }

  public async execute() {}
}

@BasePath('status')
@Public('load balancer probe')
export class StatusController extends BaseController {
  @Get()
  public ping() {
    return new Ok({ ok: true });
  }

  @Get()
  @Policy(SessionPolicy)
  public details() {
    return new Ok({ uptime: process.uptime() });
  }
}
```

If the route must stay guarded, remove `@Public` instead.

## Output

```text
warning HTTP006  src/controllers/status.ts:14:3  StatusController.ping is marked @Public but also has @Access or @Policy on it or on its class: the guard still runs.
```

## Related

- [HTTP002](HTTP002.md): a route with no guard at all.
- [Policies](../../http/13-policies.md).
- [All diagnostic codes](README.md).
