# Actions

An `action` event records that someone did something: called a route, published or ran a job, approved an invoice. Three producers write them:

| Producer | Records | Switched on by |
| --- | --- | --- |
| `Audit` of `@spinajs/audit-http` | HTTP requests to the routes where it is mounted | Mounting the middleware |
| `@Audited` of `@spinajs/audit/queue` | Publishes and executions of a job or event class | The decorator on the class |
| `audit().record()` | Your own business events | The call |

Every event goes to a trail, `default` unless the producer names another, and is stamped with the actor, trace id and client address of the request or job it was recorded in.

## HTTP requests

`Audit` is a route middleware. Mount it on a controller or a route, or as a global route middleware for every route:

```ts sample
import { Audit } from '@spinajs/audit-http';
import { BaseController, BasePath, Body, Middleware, Ok, Post } from '@spinajs/http';

@BasePath('refunds')
@Middleware(Audit, { trail: 'billing', action: 'refund' })
export class RefundsController extends BaseController {
  @Post('/')
  public create(@Body() refund: object) {
    return new Ok(refund);
  }
}
```

The event's `action` is the route name, `http:<METHOD> <mounted path>`, unless `action` is set; set for several routes at once it is a prefix and each route records `<action>.<method name>` (`refund.create` above). The URL, query and body are recorded with the keys of `redact` (`password`, `token`, `secret`, `authorization`, `cookie`, `card` by default) written `[redacted]`, and a body over `maxBodyBytes` (16384) left out.

Mounting is what switches auditing on. A rule of `audit.http.rules` (`{ match, action?, trail? }`, the first match wins) only refines a route where `Audit` is mounted.

| `outcome` | When |
| --- | --- |
| `ok` | The reply carried no error |
| `denied` | A policy of the route refused the request |
| `failed` | Any other error reply |
| `attempt` | The event a `reject` trail confirms before the route runs, and a request the client went away from whose action had not ended in time |

On a `reject` trail the attempt is written before the route runs; when it cannot be written the request is answered 503 by `AuditUnavailable` and the route does not run.

Everything else, the configuration table, rules, redaction, the event's fields and the shutdown, is in [`@spinajs/audit-http`](../audit-http/01-audit.md): see [Configuration](../audit-http/01-audit.md#configuration), [Rules](../audit-http/01-audit.md#rules), [Redaction](../audit-http/01-audit.md#redaction), [The event](../audit-http/01-audit.md#the-event), [When a request is recorded](../audit-http/01-audit.md#when-a-request-is-recorded) and [Trails and failure](../audit-http/01-audit.md#trails-and-failure).

## Jobs and events

`@Audited(action, options)` from `@spinajs/audit/queue` marks a job or event class of `@spinajs/queue`. Importing the module registers `QueueAuditHook`, which records:

- each publish, as a `queue.publish` event with the outcome `attempt` (the transport is called after the hook, so the send itself is not seen);
- each execution, as an event named `action` with the outcome `ok`, `failed`, or `denied` for a handler that throws a `PermanentJobFailure` with the reason `access_denied` (a refusal by `@spinajs/authz-queue` is not seen, see below). `data.ms` holds the time taken and `data.error` the error's name.

```ts sample
import { Audited } from '@spinajs/audit/queue';
import { NewInstance } from '@spinajs/di';
import { Job, QueueJob } from '@spinajs/queue';

@NewInstance()
@Job()
@Audited('invoice.export', { trail: 'billing', fields: ['InvoiceId'] })
export class ExportInvoice extends QueueJob {
  public InvoiceId: number;

  public async execute() {
    return { file: `invoices/${this.InvoiceId}.csv` };
  }
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `trail` | `'default'` | The trail the events go to. |
| `fields` | none | Properties of the message recorded in `data.fields`. |
| `onFailure` | the trail's | Overrides the trail's `onFailure`. |
| `omit`, `mask`, `hash` | none | Masking paths, written `data.fields.<name>`. |

The subject is `{ type: <message Name>, id: <MessageId> }`; a `MessageId` wider than the subject column is recorded by its sha256 digest, with the id itself in `data.messageId`. `data` also names the message type, the job id and the initiator.

When the effective `onFailure` is `reject`, both sides fail closed: the `queue.publish` event is confirmed before the transport is called, so a failed write rejects `emit()` with `AuditWriteFailed` and nothing is sent; and an `attempt` event is confirmed before the handler runs, so a failed write fails the delivery before the job ran. The outcome event after the handler is never thrown: the job already ran and a throw would make the queue run it again, so a lost outcome is logged on `audit-queue`.

With `@spinajs/authz-queue` installed, `AuthzQueueHook` (order -50) runs outside `QueueAuditHook` (order 0) whatever the import order, so the actor of an execution event is the principal the job runs as. Two consequences: a job that `@Job({ access })` refuses is stopped before `QueueAuditHook` runs and records no event, and on a publish `Initiator` is stamped after the event was recorded, so `data.initiator` is on execution events only.

`@Audited` throws `AuditConfigError` for an empty action, an action over 128 characters, and a second audited class of the same name: the queue tells messages apart by class name. A subclass does not inherit the rule; mark it on its own.

## Business events

For an action no producer sees, record it where it happens:

```ts sample
import { audit } from '@spinajs/audit';

export async function approveInvoice(invoiceId: string, approver: string): Promise<void> {
  await audit().record({ kind: 'action', action: 'invoice.approved', subject: { type: 'invoice', id: invoiceId }, data: { approver } }, { trail: 'billing' });
}
```

`record()` takes the write mode from the trail's `onFailure` (`confirmed` for `reject`, `deferred` for `continue`) unless `options.mode` names one; see [Write modes](01-trails-and-guarantees.md#write-modes). Recording inside the transaction of the change with `mode: 'transactional'` and `transaction` set to its `OrmDriver` makes the event commit and roll back with it; the trail's store must join transactions (`TableAuditStore`, `OutboxAuditStore`).

## Related

- [Trails and guarantees](01-trails-and-guarantees.md): the event shape, trails, write modes and masking.
- [Read auditing](03-read-auditing.md): `read` events of ORM models.
- [Authentication events](05-authn.md): `security` events of `@spinajs/authn`.
- [Message hooks](../queue/06-message-hooks.md): how `QueueAuditHook` runs around a message.
- [`@spinajs/audit-workflow`](../audit-workflow/README.md): `action` events of workflow instances and steps.
