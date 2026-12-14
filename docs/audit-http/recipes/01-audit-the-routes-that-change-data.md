# Audit the routes that change data

Record every write request of your API in the audit trail: who sent it, on which route, with what body, and how it ended. `Audit` writes one `action` event per request, with the actor, the client address and the trace id stamped from the request.

## When to use

- Support or compliance asks "who deleted this customer, and when?".
- You want every `POST`, `PUT`, `PATCH` and `DELETE` of the app on record without editing each controller.
- Admin routes must land in a trail of their own, kept longer than the rest.

## What you need

- Packages: `@spinajs/audit-http`, `@spinajs/audit`, `@spinajs/http`, and `@spinajs/audit-orm` for a trail you can read back.
- `import '@spinajs/audit-orm'` once where the app starts: it registers `TableAuditStore` and the migration that creates `audit_event`, the table of the `default` trail, on the `default` connection.
- A principal on the request for the `actor` field: the server middlewares of `@spinajs/authn-http` or `@spinajs/authz-http` set it. Without one the actor is the unattended principal.

## Steps

1. Audit every write route of the app. A global route middleware mounts `Audit` on every route; `methods` keeps it off the others.

```ts sample
// the app's config file
export default {
  http: { routes: { middlewares: ['Audit'] } },
  audit: { http: { methods: ['POST', 'PUT', 'PATCH', 'DELETE'] } },
};
```

   A route whose method is not listed does not mount the middleware at all: `GET` routes run without it.

2. Give a controller readable action names. Set on a controller, `action` is a prefix: each route records `<action>.<method name>`. Without it the action is the route name, `http:<METHOD> <mounted path>`.

```ts sample
import { Audit } from '@spinajs/audit-http';
import { BaseController, BasePath, Body, Del, Middleware, NoContent, Ok, Param, Patch, Post } from '@spinajs/http';

@BasePath('customers')
@Middleware(Audit, { action: 'customer' })
export class CustomersController extends BaseController {
  // recorded as customer.create
  @Post('/')
  public create(@Body() customer: object) {
    return new Ok(customer);
  }

  // recorded as customer.update
  @Patch(':id')
  public update(@Param() id: string, @Body() changes: object) {
    return new Ok({ id, ...changes });
  }

  // recorded as customer.remove
  @Del(':id')
  public remove(@Param() id: string) {
    return new NoContent(null);
  }
}
```

   The global `Audit` entry is skipped on this controller, so each request is recorded once, with the controller's options. `methods` is not set here, so `audit.http.methods` still applies.

   On one route, `action` is used as it is:

```ts sample
import { Audit } from '@spinajs/audit-http';
import { BaseController, BasePath, Middleware, Ok, Param, Post } from '@spinajs/http';

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Post(':id/void')
  @Middleware(Audit, { action: 'invoice.void' })
  public voidInvoice(@Param() id: string) {
    return new Ok({ id, status: 'void' });
  }
}
```

3. Send admin routes to their own trail, without touching their controllers. A rule of `audit.http.rules` matches `<METHOD or *> <path pattern>` against the mounted path; the first match wins.

```ts sample
// the app's config file
export default {
  http: { routes: { middlewares: ['Audit'] } },
  audit: {
    trails: {
      admin: { retentionDays: 3650 },
    },
    http: {
      methods: ['POST', 'PUT', 'PATCH', 'DELETE'],
      rules: [
        { match: 'DELETE /admin/**', action: 'admin.delete', trail: 'admin' },
        { match: '* /admin/**', trail: 'admin' },
      ],
    },
  },
};
```

   The trail `admin` uses `TableAuditStore` and the table `audit_admin`, which you migrate:

```ts sample
import { AuditTrailTableMigration } from '@spinajs/audit-orm';
import { Migration } from '@spinajs/orm';

@Migration('default')
export class AuditAdmin_2026_12_13_00_00_00 extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_admin';
  }
}
```

4. Read back what a user did, or everything one request did. `byActor` takes the principal key, `<type>:<id>`; `byTrace` takes the 32-digit trace id the request carried.

```ts sample
import { audit } from '@spinajs/audit';

export async function recentActionsOf(userId: string) {
  return audit().trail().byActor(`user:${userId}`, { kinds: ['action'], order: 'desc', limit: 50 });
}

export async function adminActionsOfRequest(traceId: string) {
  return audit().trail('admin').byTrace(traceId);
}
```

   A `DELETE /customers/42` by user 42 reads back like this (shortened):

```json
{
  "kind": "action",
  "action": "customer.remove",
  "outcome": "ok",
  "actor": "user:42",
  "origin": "203.0.113.7",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "data": {
    "route": "http:DELETE /customers/:id",
    "method": "DELETE",
    "url": "/customers/42",
    "status": 204,
    "ms": 12.4,
    "requestId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d"
  }
}
```

## How it works

- `Audit` runs in the `'beforePolicy'` stage: it captures the request before the policy gate, so a request a policy refuses is recorded too, with the outcome `denied`.
- It writes the event once the response finished: `ok` for a reply without an error, `denied` for a refusal of the policy gate, `failed` for any other error reply. `data.error` names the error.
- The audit context stamps `actor`, `onBehalfOf` (the impersonator), `origin` (`ClientIp`, else `realIp`) and `traceId`. `data.requestId` is the id `RequestId` set, the one in the `x-request-id` header and the access log.
- On a `continue` trail (the default) the event is deferred: buffered and written in batches. A failed write is logged on the `audit-pipeline` logger and never fails the request.
- Options merge in this order: the mount's own options, the first matching rule, `audit.http`, the defaults.

Details: [Audit](../01-audit.md), [The event](../01-audit.md#the-event), [Rules](../01-audit.md#rules).

## Variations

- **Log-only, without a database.** Set `audit: { trails: { default: { store: 'LogAuditStore' } } }`. Events become log lines and cannot be read back.
- **One controller on another trail.** `@Middleware(Audit, { trail: 'billing' })` on the controller; the trail must exist under `audit.trails`.
- **Options in a global entry.** `http.routes.middlewares: [{ service: 'Audit', options: [{ trail: 'api' }] }]` passes options as `@Middleware(Audit, { trail: 'api' })` does.
- **Check a rule in a test.** `matchesRoute('DELETE /admin/**', 'DELETE', '/admin/users/:id')` returns `true`.

## Pitfalls

- Without `@spinajs/audit-orm`, and with no `store` set for `default`, the app does not boot: `audit: trail "default" names the store "TableAuditStore", and no AuditStore is registered under that name`.
- A rule does not mount `Audit`. A route with no `Audit` mounted records nothing, whatever the rules say.
- Rules match the mounted path. Before you write one, read the path from `data.route` of an event the route already recorded.
- A request answered before routing (a 404, a server middleware's refusal, a static file) is not recorded. Neither is one refused by a `'beforePolicy'` middleware entered before `Audit`.
- An `action` that is empty or longer than 128 characters, or a trail that does not exist, fails the route's registration, so the app does not boot.
- Reads of the trail apply no authorization. Guard every route that returns events, for example with a policy ([Guard routes](../../http/recipes/03-guard-routes-with-policies-and-middlewares.md)).
- Deferred events still in the buffer are lost on a crash. `DI.dispose()` at shutdown writes them.

## See also

- [Audit](../01-audit.md)
- [Reading the trail](../../audit/02-reading-the-trail.md)
- [Trails and guarantees](../../audit/01-trails-and-guarantees.md)
- [Global route middlewares](../../http/14-route-middlewares.md#global-route-middlewares)
- [Keep secrets out of audit events](02-keep-secrets-out-of-audit-events.md)
