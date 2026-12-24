# `@spinajs/audit-http`

A route middleware that records HTTP requests in the audit trail of `@spinajs/audit`: who called which route, with what input, and how it ended. Mount `Audit` on one route, on a controller, or on every route of the application.

## Install

```sh
npm install @spinajs/audit-http @spinajs/audit-orm
npx spinajs migrate-up
```

The `default` trail is the table `audit_event` of `@spinajs/audit-orm`. Import that package, or the application does not start. To write to the log only, leave it out and [set the store of the trail](01-audit.md#the-default-trail-needs-a-store).

## Features

| Feature | What it does |
| --- | --- |
| [Audit](01-audit.md) | The middleware: options, rules per route, redaction, the event, failure |
| [Recipes](recipes/README.md) | Audit write routes, keep secrets out, refuse requests that cannot be recorded |

## Quick start

```ts sample
import { Audit } from '@spinajs/audit-http';
import '@spinajs/audit-orm'; // the store of the default trail
import { BaseController, BasePath, Del, Middleware, NoContent, Param } from '@spinajs/http';

@BasePath('admin/users')
@Middleware(Audit)
export class AdminUsersController extends BaseController {
  @Del(':id')
  public remove(@Param() _id: number) {
    return new NoContent(null);
  }
}
```

A `DELETE /admin/users/7` leaves one `action` event in the `default` trail. It holds the caller, the route, the redacted URL, the status and the time taken. A request that a policy refuses is recorded too, with the outcome `denied`.

## Not in this package

- A business event with a meaning of its own, such as `invoice.paid`: call `audit().record()`, see [Business events](../audit/04-actions.md#business-events).
- The access log of every request, without bodies: [Request storage and tracing](../http/19-request-storage-and-tracing.md).
- Logins and failed passwords: [`@spinajs/audit-authn`](../audit-authn/README.md).

## Related packages

- [`@spinajs/audit`](../audit/README.md): trails, write modes, masking, reading.
- [`@spinajs/audit-orm`](../audit-orm/README.md): trails in a database table.
- [`@spinajs/http`](../http/14-route-middlewares.md): how route middlewares are mounted and ordered.
