# Refuse requests that cannot be audited

Some actions must never run unrecorded: locking an account, changing a role, deleting data. Point their routes at a trail with `onFailure: 'reject'`, and `Audit` confirms an `attempt` event before anything of the route runs. When that write fails, the client gets 503 and the action does not run.

## When to use

- A rule or an auditor requires a record of every admin action, not "most of them".
- You would rather refuse a request than run it while the audit store is down.
- You need to find requests whose result is unknown: the server crashed, or the client left while the action ran.

## What you need

- Packages: `@spinajs/audit-http`, `@spinajs/audit`, `@spinajs/audit-orm`, `@spinajs/http`
- A trail table for the rejecting trail, migrated with `AuditTrailTableMigration` ([step 3 of Audit the routes that change data](01-audit-the-routes-that-change-data.md#steps)).

## Steps

1. Declare a rejecting trail. Its writes are confirmed: `record` returns once the store stored the event, after up to `retry.attempts` tries, within `audit.confirmTimeoutMs` (default 10000 ms) for all of them.

```ts sample
// the app's config file
export default {
  audit: {
    confirmTimeoutMs: 3000,
    trails: {
      admin: { onFailure: 'reject', retry: { attempts: 3, delay: '200ms' }, retentionDays: 3650 },
    },
  },
};
```

2. Mount `Audit` on the routes with that trail.

```ts sample
import { Audit } from '@spinajs/audit-http';
import { BaseController, BasePath, Body, Del, Middleware, Ok, Param, Post } from '@spinajs/http';

@BasePath('admin/accounts')
@Middleware(Audit, { trail: 'admin', action: 'admin.account', methods: ['POST', 'DELETE'] })
export class AdminAccountsController extends BaseController {
  // recorded as admin.account.lock
  @Post(':id/lock')
  public lock(@Param() id: string, @Body() reason: object) {
    return new Ok({ id, locked: true, reason });
  }

  // recorded as admin.account.remove
  @Del(':id')
  public remove(@Param() id: string) {
    return new Ok({ id, removed: true });
  }
}
```

   Without touching controllers, a rule does the same for every route under a path where `Audit` is mounted: `audit.http.rules: [{ match: '* /admin/**', trail: 'admin' }]`.

3. Find the requests whose result is unknown. Each request writes two events that share `data.invocation`: the `attempt` before the route and the outcome after it. An invocation with no `ok`, `denied` or `failed` event ran, or may have, without a known result.

```ts sample
import { audit } from '@spinajs/audit';
import type { StoredAuditEvent } from '@spinajs/audit';

export async function unresolvedAdminActions(from: Date): Promise<StoredAuditEvent[]> {
  const events = await audit().trail('admin').since(0, { kinds: ['action'], from, limit: 1000 });
  const resolved = new Set(events.filter((e) => e.outcome !== 'attempt').map((e) => e.data.invocation));
  return events.filter((e) => e.outcome === 'attempt' && !resolved.has(e.data.invocation));
}
```

   One page holds at most 1000 events; page further with `afterSeq` (the last `seq` you read).

```mermaid
sequenceDiagram
  participant C as Client
  participant A as Audit
  participant T as Trail admin
  participant R as Route
  C->>A: POST /admin/accounts/7/lock
  A->>T: attempt, confirmed, with data.invocation
  alt write failed after the retries
    A-->>C: 503, the policy gate and the action do not run
  else write confirmed
    A->>R: policy gate, middlewares, action
    R-->>C: response
    A->>T: outcome ok, denied or failed, same data.invocation
  end
```

## How it works

- `Audit` runs at `'beforePolicy'`. In `onBefore` it captures the request and records the `attempt` in the confirmed mode, inside the request's context, so the event carries the principal the server middlewares set.
- A failed attempt throws `AuditWriteFailed`. `AuditUnavailable`, registered by `@spinajs/audit-http` for that error, answers 503 with the problem document of a server error; the message is hidden in production.
- After the response finished, the outcome event is confirmed with `onFailure: 'continue'`: the response is out, so a failed write is logged and leaves an attempt without an outcome, as a crash would.
- A client that goes away does not cut the record short. `Audit` waits for the action, at most `abortWaitMs` (30000), and records its outcome with `data.aborted: true`, or `attempt` when it is still running.
- A trail the audit service refuses as misconfigured (`AuditConfigError`) is a server fault: the request answers 500, not 503.

Details: [Trails and failure](../01-audit.md#trails-and-failure), [A request the client went away from](../01-audit.md#a-request-the-client-went-away-from), [Write modes](../../audit/01-trails-and-guarantees.md#write-modes).

## Variations

- **Your own records fail closed too.** With `@spinajs/audit-http` installed, an `AuditWriteFailed` from anywhere in a request answers 503, so `await audit().record(event, { trail: 'admin' })` inside an action refuses the request when it cannot be written.
- **A shorter wait for clients that left.** `@Middleware(Audit, { trail: 'admin', abortWaitMs: 5000 })` records `attempt` sooner for a slow action whose client went away.

## Pitfalls

- A rejecting trail is an availability dependency: while its store is down, every audited route of that trail answers 503. Keep it to the routes that need it; leave the rest on a `continue` trail.
- Every request on the trail waits for the attempt write. A slow store slows those routes by up to `audit.confirmTimeoutMs`; set it to what the route can afford.
- On a route whose own policy authenticates the caller, the attempt is stamped with the unattended principal; only the outcome event carries the actor. Authenticate in a server middleware (`@spinajs/authn-http`) when the attempt must name the caller.
- The server middlewares run before `Audit`: a request they refuse (a CSRF check, a throttle rule) is not recorded at all.

## See also

- [Audit: Trails and failure](../01-audit.md#trails-and-failure)
- [Trails and guarantees](../../audit/01-trails-and-guarantees.md)
- [Reading the trail](../../audit/02-reading-the-trail.md)
- [Audit the routes that change data](01-audit-the-routes-that-change-data.md)
- [Stay responsive under load, in maintenance and on shutdown](../../http/recipes/08-stay-responsive-under-load.md)
