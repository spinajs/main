# Control who reads telemetry

Each telemetry endpoint has a slot in `telemetry.auth.policies`: a permission check through authz, or a policy class you name. Grant the permission to an operations role, guard the probes by network, and put your own diagnostic routes behind the same slots with `@TelemetryAccess()`.

## When to use

- Staff, not only the scraper, should read `/telemetry/*`, through a role.
- The probes must stay reachable for the cluster but not from the internet.
- You add an ops route of your own (queue depths, cache state) and want it guarded like the telemetry endpoints, configurable per deployment.

## What you need

- Packages: `@spinajs/telemetry`, `@spinajs/http`, `@spinajs/authz`, and `@spinajs/authz-rbac` for roles.
- Users that sign in through any authenticator the app has; the permission decides, not the login method.
- Background: [Endpoint access](../10-endpoint-access.md), [Custom access policies](../11-custom-access-policies.md).

## Steps

1. Configure the slots. Data endpoints default to `'AccessPolicy'` with `telemetry:read`; a list of permissions admits any one of them. Register every new permission, and grant them through a role. Assign the operations role at the global scope; a role held in one org does not open the endpoints.

```ts sample
// src/config/telemetry.ts
export default {
  telemetry: {
    auth: {
      policies: {
        health: 'InternalNetworkPolicy',
        ready: 'InternalNetworkPolicy',
        jobs: 'AccessPolicy',
      },
      permissions: {
        perf: ['telemetry:read', 'ops:debug'],
        jobs: 'ops:jobs',
      },
    },
  },
  authz: {
    permissions: {
      'ops:debug': { description: 'Read debugging telemetry' },
      'ops:jobs': { description: 'Read the job queue dashboard' },
    },
    rbac: {
      roles: {
        sre: { description: 'Site reliability', grants: ['telemetry:read', 'ops:debug', 'ops:jobs'] },
      },
    },
  },
};
```

2. Write the policy the probe slots name. It extends `BasePolicy` from `@spinajs/http`, registers with `@Injectable(BasePolicy)`, and throws to deny. The slot value is its class name.

```ts sample
import { Injectable } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { BasePolicy } from '@spinajs/http';
import type { IController, IRoute, Request } from '@spinajs/http';

const INTERNAL_PREFIXES = ['10.', '192.168.', '127.0.0.1', '::1'];

@Injectable(BasePolicy)
export class InternalNetworkPolicy extends BasePolicy {
  public isEnabled(_route: IRoute, _controller: IController): boolean {
    return true;
  }

  public async execute(req: Request): Promise<void> {
    const ip = req.storage?.realIp ?? req.ip ?? '';
    if (!INTERNAL_PREFIXES.some((prefix) => ip.startsWith(prefix))) {
      throw new Forbidden('telemetry probes are reachable from the cluster network only');
    }
  }
}
```

3. Guard your own route with a slot. `@TelemetryAccess('jobs')` reads `telemetry.auth.policies.jobs` and, for `'AccessPolicy'`, `telemetry.auth.permissions.jobs`, exactly like the built-in endpoints.

```ts sample
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { TelemetryAccess } from '@spinajs/telemetry';

declare function queueDepths(): Promise<Record<string, number>>;

@BasePath('ops')
export class JobDashboardController extends BaseController {
  @Get('jobs')
  @TelemetryAccess('jobs')
  public async jobs() {
    return new Ok({ queues: await queueDepths() });
  }
}
```

4. Check the answers. Without credentials a data endpoint answers 401; a user without the permission 403 naming it; a user with the `sre` role 200.

## How it works

- Every telemetry route carries `@TelemetryAccess('<endpoint>')`, which is `@Policy(TelemetryAccessPolicy, '<endpoint>')`. When the route registers, the policy reads its slot once:
  - `'AccessPolicy'` builds a permission check over `telemetry.auth.permissions.<endpoint>` in the authz domain `telemetry.auth.domain` (default `'root'`);
  - any other value is the class name of a registered `BasePolicy`, which then decides each request.
- A slot that cannot be honoured (not set, no permission, an unknown class) throws while the route registers, so the controller never mounts with an open route.
- `TelemetryAccessContributor` hands the permissions of every `'AccessPolicy'` slot, yours included, to the authz domain boot. A permission nobody registered fails that boot with a message naming the key.
- `req.storage.realIp` comes from the client IP middleware of `@spinajs/http`; behind a proxy, configure its trusted proxies first. See [Client IP](../../http/17-client-ip-and-trust-proxy.md).

## Variations

- **Open one data endpoint.** Name the public policy: `telemetry.auth.policies.stats: 'PublicPolicy'`.
- **Skip the checks on a developer machine.** `telemetry.auth.skipInDevelopment: true` lets `'AccessPolicy'` slots through only when the configuration env is development and `configuration.isProduction` is not `true`; a missing env counts as production. Put it in a local override, never in a shared file.
- **Admit the load balancer by a shared header** instead of an IP range: a `BasePolicy` that compares a header digest with `timingSafeEqual`; see [Custom access policies](../11-custom-access-policies.md#admit-only-the-load-balancer-by-a-shared-header).
- **Check in another authz domain**, eg. a tenant domain: `telemetry.auth.domain`.

## Pitfalls

- **An empty slot does not open an endpoint**; it stops the whole controller from registering, probes included. Name `'PublicPolicy'` instead.
- **Policy groups combine with OR.** `@TelemetryAccess('jobs')` plus `@Policy(InternalNetworkPolicy)` lets in anyone either admits. For AND, use one group: `@Policy([TelemetryAccessPolicy, InternalNetworkPolicy], 'jobs')`.
- **A named policy must resolve synchronously.** One that extends `AsyncService` resolves to a promise and fails the slot.
- **`isEnabled()` returning `false` does not deny**; it steps aside, and a route with no other applicable policy then runs unguarded. Deny by throwing `Forbidden` in `execute()`.
- **Slots are read once, when routes register.** A change needs a restart.

## See also

- [Endpoint access](../10-endpoint-access.md)
- [Custom access policies](../11-custom-access-policies.md)
- [`@spinajs/http` policies](../../http/13-policies.md)
- [Scrape your app with Prometheus](01-scrape-metrics-with-prometheus.md)
