# `@spinajs/scheduler-http`

An HTTP API for `@spinajs/scheduler`: list schedules and runs, start, cancel, retry and pause, and follow a run live. Every route calls one method of `SchedulerService`, the same method the `scheduler:*` commands call, and is guarded by a permission.

## Install

```sh
npm install @spinajs/scheduler @spinajs/scheduler-http
```

> [!NOTE]
> Installing the package turns the routes on, also without an import: its configuration adds the controllers. With a [manifest](../configuration/03-config-files.md#with-a-manifest) in the mode `prefer` or `require`, the application must list the package as a dependency.

## Features

| Feature | What it does |
| --- | --- |
| [Endpoints](01-endpoints.md) | Every route with its body, its answer and its error statuses |
| [Live updates](02-live-updates.md) | Server-Sent Events of one run or of a whole schedule |
| [Permissions](#permissions) | Three permissions: read, run and manage, checked in the tenant of the request |

## Quick start

Import the scheduler before the ORM resolves, so that the ORM knows its models:

```ts sample
import '@spinajs/scheduler';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

export async function start(): Promise<void> {
  await DI.resolve(Orm);
}
```

Give a role the permissions. Roles and `authz:assign` need `@spinajs/authz-rbac`:

```ts sample
// config/authz.ts
export default {
  authz: {
    rbac: {
      roles: {
        'scheduler-operator': { grants: ['scheduler:read', 'scheduler:run'] },
      },
    },
  },
};
```

Assign it, then start a run and wait for its end:

```sh
npx spinajs authz:assign user:7 scheduler-operator
```

```http
POST /scheduler/schedules/close-day/runs
Content-Type: application/json

{ "wait": true }
```

Without `-s` the role holds everywhere, also inside [every tenant](#permissions) the user can enter.

## Not in this package

- Defining schedules, retries and steps: [`@spinajs/scheduler`](../scheduler/README.md).
- An admin page: the package answers JSON and event streams only.
- An audit trail of operator actions: [`@spinajs/audit-scheduler`](../audit-scheduler/README.md).

## Permissions

| Permission | Allows |
| --- | --- |
| `scheduler:read` | Lists, details, error groups, live events, with [the data of the runs](01-endpoints.md#what-a-run-shows) |
| `scheduler:run` | Run now, cancel, retry, retry failed |
| `scheduler:manage` | Pause, resume, error status, prune |

A route checks one permission only, so a role that runs schedules needs `scheduler:read` too to see them. With `@spinajs/authz-rbac`, the role `admin` holds all three through the sub-role `admin.scheduler`.

The permission is checked where the request runs. This needs `import '@spinajs/tenancy/scheduler'`. Without it every check is at `$global`, and a request reaches the schedules and runs of no tenant:

| Request | Checked at | Reaches |
| --- | --- | --- |
| Without a tenant | `$global` | The schedules and runs of no tenant |
| Inside a tenant | `tenant:<id>` | The runs of that tenant, of schedules with `tenancy: 'each'` |
| Across all tenants (`@AllTenants(reason)`) | `$global` | Everything; a schedule with `tenancy: 'each'` named in the path answers 400, except for its event stream |

A role held at `$global` passes in every tenant the user can enter, unless a deny role or a token limited to another tenant bars it. A role assigned at `tenant:acme` passes inside acme only.

Error groups, prune and the event stream of a schedule are always checked at `$global`, because their data is not kept per tenant.

A role for the operators of one tenant names its scope, and is assigned there with `npx spinajs authz:assign user:7 scheduler.tenant-operator -s tenant:acme`:

```ts
'scheduler.tenant-operator': { scopeTypes: ['tenant'], grants: ['scheduler:read', 'scheduler:run'] },
```

When every route of the application needs a tenant, give platform operators a path without one:

```ts sample
import { BasePath } from '@spinajs/http';
import { SchedulesController } from '@spinajs/scheduler-http';
import { NoTenant } from '@spinajs/tenancy-http';

@NoTenant()
@BasePath('platform/schedules')
export class PlatformSchedulesController extends SchedulesController {}
```

How schedules run per tenant: [Per-tenant schedules](../scheduler/README.md#per-tenant-schedules).

## Who took an action

Each action writes a log line with its caller as `triggeredBy`. A run started or retried by hand also stores it:

| Caller | `kind` |
| --- | --- |
| A user with a session | `user` |
| A user's API token, or an agent that acts for a user | `token`, with the id of the user |
| A service | `service` |

Any other caller gets 403. The name is the `Login` of the user, else the `Email`.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `scheduler.http.sse.heartbeat` | `15000` | Milliseconds between two `: ping` comments on an event stream; `0` sends none |
| `scheduler.http.runWaitTimeout` | `30000` | Milliseconds a request with `wait: true` waits for the end of the run |

## Related packages

- [`@spinajs/scheduler`](../scheduler/README.md): the service behind the routes; [Inspect, cancel, retry and pause runs](../scheduler/recipes/05-operate-runs.md) does the same in code and from a terminal.
- [`@spinajs/authz-http`](../authz-http/README.md): the `@Access` guard of the routes.
- [`@spinajs/tenancy`](../tenancy/08-scheduler.md): schedules that run once per tenant.
