# Stay responsive under load, in maintenance and on shutdown

Bound how long a request may take, shed load before the process drowns, switch the app into maintenance without a deploy, and stop it without cutting requests in half. Each of these is one server middleware turned on in configuration; the answers are fast, logged and carry `x-request-id`.

## When to use

- A slow database or upstream call must not hold clients until the proxy gives up.
- Traffic spikes, and an overloaded instance should say "busy, retry" instead of queueing work it cannot finish.
- You run a migration and need the API closed for a while, health checks excepted.
- Rolling deploys stop instances while requests are in flight.

## What you need

- Packages: `@spinajs/http`, `@spinajs/di`, `@spinajs/exceptions`
- A running app; see [Build a validated JSON API](01-build-a-json-api.md).

## Steps

1. Turn the guards on in a config file of the app:

```ts title="src/config/resilience.ts"
export default {
  http: {
    // 504 when nothing was sent after 10 s; keep it below the proxy's own timeout
    deadline: { enabled: true, ms: 10000 },
    // 503 with Retry-After: 2 above 200 requests in flight in this process
    concurrency: { enabled: true, max: 200, retryAfter: 2 },
    maintenance: {
      enabled: false,
      retryAfter: 600,
      // still answered during maintenance; the admin path lets you switch it off again
      allow: ['/health', '/admin/maintenance'],
    },
    // grace period for in-flight requests on stop()
    shutdownTimeout: 15000,
  },
};
```

2. Give slow routes a shorter deadline with `@Deadline(ms)`, and pass `req.storage.signal` to their I/O. JavaScript cannot interrupt an action; the signal makes `fetch`, timers and drivers that take one stop early.

```ts sample
import { BaseController, BasePath, Deadline, Get, Ok, Req, Request } from '@spinajs/http';

@BasePath('rates')
export class RatesController extends BaseController {
  /** 504 after 3 s, and the upstream call is aborted with it */
  @Get('/')
  @Deadline(3000)
  public async current(@Req() req: Request) {
    const upstream = await fetch('https://rates.internal.example/eur', { signal: req.storage.signal });
    return new Ok(await upstream.json());
  }
}
```

3. Switch maintenance at runtime from a guarded admin route. `enable()` and `disable()` win over `http.maintenance.enabled`.

```ts sample
import { DI } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { BaseController, BasePath, BasePolicy, ConcurrencyLimit, Get, MaintenanceMode, NoContent, Ok, Policy, Post } from '@spinajs/http';
import * as express from 'express';

class OpsTokenPolicy extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public async execute(req: express.Request): Promise<void> {
    if (!process.env.OPS_TOKEN || req.headers.authorization !== `Bearer ${process.env.OPS_TOKEN}`) {
      throw new Forbidden('operations token required');
    }
  }
}

@BasePath('admin/maintenance')
@Policy(OpsTokenPolicy)
export class MaintenanceController extends BaseController {
  @Post('on')
  public on() {
    DI.get(MaintenanceMode)!.enable();
    return new NoContent(null);
  }

  @Post('off')
  public off() {
    DI.get(MaintenanceMode)!.disable();
    return new NoContent(null);
  }

  @Get('/')
  public state() {
    return new Ok({ maintenance: DI.get(MaintenanceMode)!.Active, inFlight: DI.get(ConcurrencyLimit)?.InFlight ?? 0 });
  }
}
```

4. Stop gracefully on `SIGTERM`. `stop()` stops accepting connections, waits for in-flight requests up to `http.shutdownTimeout`, and answers requests that still arrive on kept-alive connections with 503 and `Connection: close`, so clients reconnect to another instance.

```ts sample
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';
import { Log } from '@spinajs/log';

async function main() {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }
  await DI.resolve(Configuration);
  await DI.resolve(fsService);
  await DI.resolve(Controllers);

  const server = await DI.resolve(HttpServer);
  await server.start();

  process.once('SIGTERM', async () => {
    await server.stop();
    // process.exit() drops what a log target still buffers
    await Log.flushAll();
    process.exit(0);
  });
}

void main();
```

5. Try it:

```sh
curl -i -X POST -H "authorization: Bearer $OPS_TOKEN" localhost:3000/admin/maintenance/on   # 204
curl -i localhost:3000/rates          # 503, Retry-After: 600, {"error":{"code":"maintenance",...}}
curl -i -H "authorization: Bearer $OPS_TOKEN" localhost:3000/admin/maintenance   # 200: an allowed path
curl -i -X POST -H "authorization: Bearer $OPS_TOKEN" localhost:3000/admin/maintenance/off  # 204
```

## How it works

Each guard is a server middleware with a fixed `Order`, before throttling (3), CSRF (4), authentication (5) and routing. The request id (1) and the access log (2) have run when any of them answers, so the refusals are logged and carry `x-request-id`:

| Order | Middleware | Answers |
| --- | --- | --- |
| -0.3 | `RequestDeadline` | sets `req.storage.signal` and `deadline`; 504 `deadline_exceeded` when nothing was sent in time |
| 2.5 | `MaintenanceMode` | 503 `maintenance` with `Retry-After` outside the allowed paths; 503 `shutting_down` with `Connection: close` while the server stops (always mounted) |
| 2.6 | `ConcurrencyLimit` | 503 `overloaded` with `Retry-After` above `max` requests in flight; a slot is freed when the response finished or the client went away |

`@Deadline(ms)` mounts a route middleware that moves the deadline earlier, never later. Details: [Request deadlines](../29-request-deadlines.md), [Maintenance mode](../27-maintenance-mode.md), [Concurrency limit](../28-concurrency-limit.md), [HTTP server lifecycle](../01-http-server.md#lifecycle).

## Variations

- **Readiness probe.** `ConcurrencyLimit.InFlight` and `HttpServer.State` tell a health route whether to take traffic.
- **Read-only mode.** A server middleware of your own can refuse only writes while reads go on ([custom server middleware](../15-server-middlewares.md#servermiddleware-custom-implementation)).
- **Per-client limits.** `ConcurrencyLimit` caps the whole process; use [`@RateLimit`](06-rate-limit-routes.md) or `http.throttle` to cap one client.
- **Slow-request warnings.** `http.slowRequest.*` logs requests over a threshold; `@SlowThreshold(ms)` changes it per route ([Request storage and tracing](../19-request-storage-and-tracing.md)).

## Pitfalls

- `enable()` and `disable()` switch only this process. Behind a load balancer, switch every instance, or use `http.maintenance.enabled`.
- Leave the admin route in `http.maintenance.allow`, or maintenance cannot be switched off over HTTP; and guard it with a policy, since anyone who can call it can take the service down.
- `http.maintenance` is read at the first request; changing it later does nothing. Use `enable()` and `disable()`.
- A 504 or a client that went away frees the concurrency slot while the action may still run. Pass `req.storage.signal` to its I/O, or the work goes on unseen.
- Work that must outlive the request (a background job it starts) must not take `req.storage.signal`.
- Long-lived responses (server-sent events, large downloads) hold a concurrency slot until they end; size `max` for them.

## See also

- [Request deadlines](../29-request-deadlines.md)
- [Concurrency limit](../28-concurrency-limit.md)
- [Maintenance mode](../27-maintenance-mode.md)
- [Server middlewares](../15-server-middlewares.md)
