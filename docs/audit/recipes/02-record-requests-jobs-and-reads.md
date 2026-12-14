# Record requests, jobs, reads and logins without record() calls

Most of a trail can fill itself. Producer packages record HTTP requests, queue jobs, reads of sensitive rows, logins, scheduler operations, file access and row changes. Each one is switched on by a decorator, a middleware or one import plus a configuration key. `@spinajs/audit` itself records nothing until something asks.

## When to use

- You need "who called this endpoint, with which outcome" for a group of routes.
- A job that moves money or data must leave a record of who queued it and how it ended.
- Reading a medical or payroll record must be accountable, not only changing it.
- Logins, failed passwords and impersonations belong in the same trail as the rest.

## What you need

- Packages: `@spinajs/audit`, `@spinajs/audit-orm`, and the producers you use:

| Records | Package | Switched on by | Events |
| --- | --- | --- | --- |
| HTTP requests | `@spinajs/audit-http` | `@Middleware(Audit, options)` on a controller or route | `action`, `http:<METHOD> <path>` or your action |
| Queue jobs and events | `@spinajs/audit/queue` | `@Audited(action, options)` on the message class | `action`: `queue.publish`, then your action per execution |
| Reads of model rows | `@spinajs/audit-orm` | `@AuditReads(options)` on the model | `read`, `<table>.read` |
| Logins, MFA, tokens, impersonation | `@spinajs/audit-authn` | the import; `audit.authn.trail` | `security`, the authn event's type |
| Scheduler operator actions and runs | `@spinajs/audit-scheduler` | the import; `audit.scheduler.trail` | `action`: `scheduler.action.<name>`, `scheduler.run.finished` |
| File access | `@spinajs/audit-fs` | the import; `audit.fs.providers` | `read`, `action` or `data`: `fs.<action>` |
| Inserts, updates, deletes | `@spinajs/orm-history` | `@History()` on the model | `data`, in the write's transaction |

- A migration for every trail table you name, see [Record who did what in your own code](01-record-your-own-events.md#steps)

## Steps

1. Import the producers and give each a trail. The `security` trail that logins use by default only writes log lines; `logins` below is a table you can query.

```ts sample
// app entry
import '@spinajs/audit-orm';
import '@spinajs/audit-authn';
import '@spinajs/audit-scheduler';
import '@spinajs/audit-fs';

// config/audit.ts
export default {
  audit: {
    trails: {
      billing: { onFailure: 'reject', retentionDays: 3650 },
      medical: { onFailure: 'reject', retentionDays: 3650 },
      logins: { retentionDays: 365 },
      operations: { retentionDays: 730 },
    },
    authn: { trail: 'logins' },
    scheduler: { trail: 'operations' },
    // `contracts` is a provider of fs.providers; writes and deletes are recorded only when `access` lists them.
    fs: { trail: 'operations', providers: { contracts: { access: ['read', 'write', 'delete', 'share'] } } },
  },
};
```

2. Mount `Audit` on the controllers whose requests you record. `action` set on a controller is a prefix: the route below records `refund.create`. Request bodies are recorded with `password`, `token`, `secret`, `authorization`, `cookie` and `card` keys written `[redacted]`.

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

3. Mark the jobs. `fields` copies message properties into `data.fields`; masking paths are written `data.fields.<name>`.

```ts sample
import { Audited } from '@spinajs/audit/queue';
import { NewInstance } from '@spinajs/di';
import { Job, QueueJob } from '@spinajs/queue';

@NewInstance()
@Job()
@Audited('payout.send', { trail: 'billing', fields: ['AccountId', 'Iban', 'Amount'], mask: ['data.fields.Iban'] })
export class SendPayout extends QueueJob {
  public AccountId: number;

  public Iban: string;

  public Amount: number;

  public async execute() {
    return { sent: true };
  }
}
```

4. Mark the models whose reads must be accounted for. With `columns`, only selects that return one of those columns are recorded; the default `onFailure: 'reject'` returns no rows that could not be recorded.

```ts sample
import { AuditReads } from '@spinajs/audit-orm';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('patient')
@AuditReads({ trail: 'medical', columns: ['Diagnosis', 'Notes'] })
export class Patient extends ModelBase<Patient> {
  @Primary()
  public Id: number;

  public Name: string;

  public Diagnosis: string;

  public Notes: string;
}
```

## How it works

Every producer calls `audit().record()` with its own event shape, and the service stamps the actor, trace id and client address from the request store, as for your own events. So one request leaves a set of events that share a `traceId`: the HTTP action, the rows it read, the jobs it queued. [Show a record's history, a user's activity and one request](03-read-the-trail.md) reads them back.

A `reject` trail makes a producer fail closed:

- `Audit` on a `reject` trail writes an `attempt` event before the route runs; when it cannot, the request gets 503 and the route does not run.
- `@Audited` with an effective `onFailure` of `reject` (its own option, else the trail's) confirms the `queue.publish` event before the message is sent, and an `attempt` event before the handler runs.
- `@AuditReads` writes the events of a select before the rows reach the caller. It has its own `onFailure`, `reject` by default: a failed write fails the select with `AuditWriteFailed`.
- `@spinajs/audit-authn` on a `reject` trail stops a login whose event cannot be stored, and revokes the session it issued.

## Variations

- **One rule for many routes.** `audit.http.rules` entries (`{ match: 'POST /admin/**', trail: 'operations' }`) refine routes where `Audit` is mounted; the first match wins. See [Rules](../../audit-http/01-audit.md#rules).
- **A model of another package.** `registerAuditReads(Model, options)` declares the read rule without the decorator; `mode: 'query'` records one event per select instead of one per row.
- **Row history with before and after values.** `@History()` of `@spinajs/orm-history` writes `data` events to the built-in `history` trail in the transaction of each write. See [`@spinajs/orm-history`](../../orm-history/README.md).
- **Logins only to the log.** Leave `audit.authn.trail` unset: the `security` trail writes one line per event on the logger `audit.security`, with the actor, address and identity hashed. Set `audit.hashKey.secret` so the hashes match across processes.

## Pitfalls

- **Mounting is what switches HTTP auditing on.** A rule in `audit.http.rules` alone records nothing.
- **Raw SQL is not seen by `@AuditReads`.** Only selects built from a model are recorded; `driver.select()` and raw queries of an audited table are not.
- **`@Audited` is not inherited.** Mark each subclass on its own, and give audited classes unique names: the queue matches messages by class name.
- **A job refused by `@spinajs/authz-queue`** is stopped before the audit hook runs and records no execution event.
- **Failing closed costs availability.** `@AuditReads` with its default `onFailure: 'reject'`, and logins on a `reject` trail, make the trail's store a dependency of every audited select or login. Pass `onFailure: 'continue'` where a lost event is acceptable.

## See also

- [Actions](../04-actions.md)
- [Read auditing](../03-read-auditing.md)
- [Authentication events](../05-authn.md)
- [`@spinajs/audit-http`](../../audit-http/01-audit.md)
- [`@spinajs/audit-fs`](../../audit-fs/01-file-actions.md)
- [`@spinajs/audit-scheduler`](../../audit-scheduler/README.md)
