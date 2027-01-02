# Show only the actions the caller may take

A button that answers 403 when clicked is a bad screen. `@spinajs/authz-http` serves the caller's own access to the client: ask for every button of a screen in one `POST /user/access/checks` call, keep the answers until the `X-Access-Epoch` header changes, and refetch when the server pushes `authz.changed`.

## When to use

- A single-page app or a mobile client hides or disables actions the caller may not take.
- A form marks fields read-only when the caller may not write them.
- A navigation menu shows only the sections the caller may open.

## What you need

- Packages: `@spinajs/authz-http` on the server; any HTTP client in the app.
- The routes behind the buttons guarded with `@Access` ([Check the record a route works on](02-check-the-record-a-route-works-on.md)). The answers here only mirror those checks; the server still decides.
- For a client on another origin, `X-Access-Epoch` in the exposed CORS headers:

```ts
// config/http.ts
export default {
  http: { cors: { exposedHeaders: ['X-Access-Epoch'] } },
};
```

## Steps

1. Ask for a whole screen in one call. An entry names an object and an action; a bare action becomes `<object.type>:<action>`, `id: '*'` asks about the type ("may I create one"), and `context.field` narrows the answer to one field.

```json
{
  "checks": [
    { "object": { "type": "task", "id": "42" }, "permission": "update" },
    { "object": { "type": "task", "id": "42" }, "permission": "delete" },
    { "object": { "type": "project", "id": "3" }, "permission": "add-task" },
    { "object": { "type": "employee", "id": "7" }, "permission": "update", "context": { "field": "salary" } }
  ]
}
```

```json
{ "results": [true, false, true, false], "reasons": [null, "no_access", null, "field_denied"] }
```

2. Keep the answers on the client and drop them when the epoch changes. The server sets `X-Access-Epoch` on every reply to a request with a principal; it changes on login, role switch, MFA elevation and impersonation, and when a token's or link's limits change.

```ts sample
export interface AccessCheck {
  object: { type: string; id: string };
  permission: string;
  context?: { field: string; fieldMode?: 'read' | 'write' };
}

interface AccessChecksAnswer {
  results: boolean[];
  reasons: (string | null)[];
}

const MAX_CHECKS = 100;

export class AccessCache {
  private epoch: string | null = null;
  private readonly answers = new Map<string, boolean>();

  constructor(private readonly baseUrl: string) {}

  /** Call with every API response, so a new epoch drops the old answers. */
  public observe(res: Response): void {
    const epoch = res.headers.get('X-Access-Epoch');
    if (epoch !== null && epoch !== this.epoch) {
      this.answers.clear();
      this.epoch = epoch;
    }
  }

  /** On an `authz.changed` event: an admin changed roles or policies. */
  public clear(): void {
    this.answers.clear();
  }

  public async can(checks: AccessCheck[]): Promise<boolean[]> {
    const missing = checks.filter((c) => !this.answers.has(JSON.stringify(c)));
    for (let i = 0; i < missing.length; i += MAX_CHECKS) {
      const batch = missing.slice(i, i + MAX_CHECKS);
      const res = await fetch(`${this.baseUrl}/user/access/checks`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ checks: batch }),
      });
      if (!res.ok) {
        throw new Error(`access checks answered ${res.status}`);
      }
      this.observe(res);
      const { results } = (await res.json()) as AccessChecksAnswer;
      batch.forEach((check, n) => this.answers.set(JSON.stringify(check), results[n]));
    }
    return checks.map((c) => this.answers.get(JSON.stringify(c)) ?? false);
  }
}

// A task screen: which buttons to show.
export async function taskButtons(access: AccessCache, taskId: string) {
  const [edit, remove] = await access.can([
    { object: { type: 'task', id: taskId }, permission: 'update' },
    { object: { type: 'task', id: taskId }, permission: 'delete' },
  ]);
  return { edit, remove };
}
```

3. Listen for pushed changes. An authenticated client opens `GET /user/access/events` (server-sent events) and calls `clear()` on each `authz.changed` event; its `data.objects` names the changed objects when the change is exact ([Access events](../08-access-events.md)).

4. For a menu, read `GET /user/access` once: it lists the permissions the caller holds at the global level, each with `conditional: true` when it holds only on some rows.

## How it works

- `AccessController` answers for the request's principal only, in the domain `authz.http.access.domain` (default `root`). A `subject` naming anyone else is answered `false` with `subject_mismatch`.
- `POST /user/access/checks` sends the valid entries to `AuthzService.checkAll()` in one call, which loads the rows it needs for the whole batch together. A malformed entry gets its own `false` with `invalid_request`; the rest are still answered, in request order.
- An answer is `true` only for a definite allow: allowed, not conditional, and, with `context.field`, the field in the decision's read or write set (`fieldMode`, default `write`) minus `neverRead`.
- `X-Access-Epoch` is a hash of the principal's key, its session handle and its ceiling, set by `AccessEpochMiddleware` on the way out, error replies included.

Details: [Client access API](../07-client-access-api.md).

## Variations

- **Flags inside list rows.** A list route can return `$access` per row with `.withAccess([...])`, the same answers without a second request ([List only the rows the caller may see](03-list-only-what-the-caller-may-see.md)).
- **Over a socket.** `@spinajs/http-socket` pushes the same access changes on the socket connection ([Access change push](../../http-socket/11-access-change-push.md)).
- **Your own route with the same body.** `@Body({ required: true }) body: AccessChecksDto` reads and validates the body, and `answerClientChecks()` answers `body.checks` ([Client access API](../07-client-access-api.md#services-and-extension-points)).

## Pitfalls

- **Hiding a button is not a check.** Keep `@Access` on every route; a client can always send the request.
- **"Only on some rows" answers `false`.** An entry the engine answers conditionally gets `false` with reason `conditional`, as `id: '*'` does for an owner-only grant. Show such actions and let the route decide.
- **At most 100 entries per call.** A longer list is a 400 for the whole request; the sample splits it.
- **The batch route is rate-limited**: 120 calls per 60 s per principal by default (`authz.http.rateLimit.checks`, [Rate limits](../11-rate-limits.md)). Cache the answers; do not ask on every render.
- **A role granted by an admin does not change the epoch.** Such changes arrive only as `authz.changed` events.
- **Without the CORS exposure a browser on another origin never sees `X-Access-Epoch`**, and the cache never drops its answers.

## See also

- [Client access API](../07-client-access-api.md)
- [Access events](../08-access-events.md)
- [Rate limits](../11-rate-limits.md)
- [Protecting routes](../01-protecting-routes.md)
