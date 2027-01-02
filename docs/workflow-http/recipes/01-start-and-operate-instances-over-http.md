# Start and operate workflow instances over HTTP

Install `@spinajs/workflow-http` and your workflows get a REST API under `/workflow/instances`: start an instance, page through instances, read one with its journal, cancel it and retry it after a failure. This recipe starts a ledger sync from a back office and retries every failed sync after the accounting system was down.

## When to use

- A back office, an admin UI or another service starts workflows and shows their progress.
- Operators must find failed instances and retry them, or cancel instances that are no longer needed, without a database console.

## What you need

- Packages: `@spinajs/workflow`, `@spinajs/workflow-http`, `@spinajs/http`, `@spinajs/authz-http`
- A running workflow engine: your workflow folders in `system.dirs.workflows` and `WorkflowWorker` resolved on the replicas that run instances ([Running the engine](../../workflow/05-operations.md#running-the-engine)).
- Signed-in callers holding the `workflow:*` permissions. The `admin` role of `@spinajs/authz-rbac` holds all four; other roles are set up in [Give each team the workflow permissions it needs](03-give-each-team-the-workflow-permissions.md).

## Steps

1. Write the workflow. Its name is what HTTP clients send in `workflow`.

```ts sample
import { Workflow, WorkflowDefinition, type WorkflowContext } from '@spinajs/workflow';

interface LedgerSyncInput {
  invoiceId: string;
}

// stands for the accounting system's client
declare function pushInvoice(invoiceId: string, signal: AbortSignal): Promise<{ entryId: string }>;
declare function markSynced(invoiceId: string, entryId: string): Promise<void>;

@Workflow('ledger-sync', { retry: { attempts: 5 } })
export class LedgerSyncWorkflow extends WorkflowDefinition<LedgerSyncInput, string> {
  public async run(ctx: WorkflowContext<LedgerSyncInput>): Promise<string> {
    const entry = await ctx.step('push', ({ signal }) => pushInvoice(ctx.input.invoiceId, signal));
    await ctx.step('mark-synced', () => markSynced(ctx.input.invoiceId, entry.entryId));
    return entry.entryId;
  }
}
```

2. Install the HTTP package. Its config module adds the controller folder to `system.dirs.controllers`, so there is nothing to register:

```sh
npm install @spinajs/workflow-http
```

3. Start an instance. Pass your own `id` to make the start safe to repeat: the first call answers 201, a repeated one 200 with `created: false`, and no second instance runs.

```sh
curl -i -X POST localhost:3000/workflow/instances \
  -H 'content-type: application/json' -b session.txt \
  -d '{ "workflow": "ledger-sync", "id": "ledger-sync-INV-1001", "input": { "invoiceId": "INV-1001" } }'
# 201 { "id": "ledger-sync-INV-1001", "created": true }
```

4. Read the instance. `GET /workflow/instances/:id` answers its status and journal rows (`steps`) and the signals still waiting to be consumed (`pendingEvents`). Errors carry only `name`, `message` and `step`; the input and the result are left out.

```sh
curl -b session.txt localhost:3000/workflow/instances/ledger-sync-INV-1001
```

```json
{
  "id": "ledger-sync-INV-1001",
  "workflow": "ledger-sync",
  "version": 1,
  "status": "failed",
  "reason": "error",
  "error": { "name": "LedgerUnavailable", "message": "503 from ledger API", "step": "push" },
  "wakeAt": null,
  "waitingFor": null,
  "attempt": 5,
  "cancelRequested": false,
  "createdAt": 1765612800000,
  "updatedAt": 1765613100000,
  "finishedAt": 1765613100000,
  "steps": [
    { "seq": 1, "key": "step:push#1", "kind": "step", "status": "failed", "attempt": 5, "error": { "name": "LedgerUnavailable", "message": "503 from ledger API" }, "startedAt": 1765612800000, "finishedAt": 1765613100000 }
  ],
  "pendingEvents": []
}
```

5. Page through instances and act on them. The list is an array ordered by id. A full page has a `Link` header with the address of the next one, filters included, such as `</workflow/instances?workflow=ledger-sync&limit=200&after=ledger-sync-INV-1200>; rel="next"`; a short page is the last one and has none. This script retries every failed ledger sync once the accounting system is back:

```ts sample
import type { WorkflowInstanceSummary } from '@spinajs/workflow-http';

const BASE = 'https://backoffice.example.com/workflow/instances';

async function call(method: 'GET' | 'POST', url: string, cookie: string): Promise<Response> {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json', cookie } });
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
  return res;
}

// the link is a path without a host, so it is resolved against the address that was called
function nextPage(res: Response): string | undefined {
  const target = /<([^>]+)>; rel="next"/.exec(res.headers.get('link') ?? '')?.[1];
  return target === undefined ? undefined : new URL(target, res.url).href;
}

export async function retryFailedSyncs(cookie: string): Promise<string[]> {
  const retried: string[] = [];
  let url: string | undefined = `${BASE}?workflow=ledger-sync&status=failed&limit=200`;
  while (url) {
    const res = await call('GET', url, cookie);
    for (const instance of (await res.json()) as WorkflowInstanceSummary[]) {
      if (instance.error?.step !== 'push') continue;
      await call('POST', `${BASE}/${encodeURIComponent(instance.id)}/retry`, cookie);
      retried.push(instance.id);
    }
    url = nextPage(res);
  }
  return retried;
}
```

6. Cancel an instance that is no longer needed. The answer is 202 with the instance as it is now; the instance ends `cancelled` at its next activation.

```sh
curl -X POST localhost:3000/workflow/instances/ledger-sync-INV-1002/cancel \
  -H 'content-type: application/json' -b session.txt -d '{ "reason": "invoice voided" }'
```

## How it works

`WorkflowInstancesController` maps each route to one `WorkflowService` method and guards it with `@Access`:

| Route | Calls | Permission | Answers |
| --- | --- | --- | --- |
| `GET /workflow/instances` | `list({ workflow, status, limit, after })` | `workflow:read` | 200 an array, the next page in `Link`; `limit` 1-500, default 50 |
| `GET /workflow/instances/:id` | `details(id)` | `workflow:read` | 200 the instance, `steps`, `pendingEvents`; 404 |
| `GET /workflow/instances/:id/payload` | `details(id)` | `workflow:read-payload` | 200 the same with the input, the result and full errors; 404 |
| `POST /workflow/instances` | `start(workflow, input, { id, version })` | `workflow:manage` | 201 or 200 `{ id, created }`; 400 unknown workflow; 409 |
| `POST /workflow/instances/:id/cancel` | `cancel(id, reason)` | `workflow:manage` | 202 the instance; 404 |
| `POST /workflow/instances/:id/retry` | `retry(id)` | `workflow:manage` | 202 the instance; 404; 409 |
| `POST /workflow/instances/:id/signals/:name` | `signal(...)` | `workflow:signal` | 202 `{ accepted, reason? }`; 403 when the waiting step refuses the signer; 404 ([Let users answer a waiting workflow over HTTP](02-let-users-answer-a-waiting-workflow.md)) |

- The routes check at `$global`, or at the tenant of the request in a multi-tenant app: a role passes when it is assigned at the global scope or at that tenant. With no tenant the signal route is checked on its type.
- Bodies and query values are validated before the action runs: an unknown property, a `status` that is not a workflow status (`running`, `sleeping`, `waiting`, `compensating`, `completed`, `failed`, `compensated`, `cancelled`) or a `limit` over 500 answers 400.
- The workflow errors bring their status with them: `WorkflowNotFound` 404, `WorkflowNotRegistered` 400, `WorkflowIdConflict`, `WorkflowStartConflict` and `WorkflowNotRetryable` 409. A controller of your own that calls `WorkflowService` answers the same.
- Retry resumes a failed instance from its failed step with a fresh attempt budget, or a `compensation-failed` instance from its failed compensation ([Operating instances](../../workflow/05-operations.md#operating-instances)).

The full route list is in the [package README](../README.md).

## Variations

- **Several statuses.** `status=sleeping,waiting` lists both; the values are comma-separated, without spaces.
- **Pin a version.** `"version": 2` in the start body starts that version of the workflow ([Versioning](../../workflow/04-versioning.md)).
- **Tenants.** With `@spinajs/tenancy/workflow` imported, the routes read and change the instances of the request's tenant. Instance ids are shared by all tenants, so put the tenant into the ids you choose (`acme:ledger-sync-INV-1001`) ([Workflow instances in a tenant](../../tenancy/10-workflow.md)). An instance of another tenant, or of none, answers 404.

## Pitfalls

- **A start without `id` is not safe to repeat.** The server generates a new id each time, so a client that retries after a timeout starts a second instance. Derive the id from your data (`ledger-sync-INV-1001`).
- **409 on start** means the `id` belongs to another workflow, or a start with the same `id` committed concurrently inside a transaction that cannot see it (`WorkflowStartConflict`). Retry the start in the second case.
- **Cancel answers 202 for every instance it finds.** Only `running`, `sleeping` and `waiting` instances are cancelled; a completed, failed or compensating one is left as it is, and `cancelRequested` in the answer stays `false`.
- **Retry answers 409** for an instance that is not `failed`, that failed by passing its deadline (`reason: "timeout"`), or that changed while it was being retried.
- **The last full page has one more request.** `Link` is sent whenever a page is full, so when the last page is exactly full a client reads one empty page after it.
- **The `Link` address is a path without a host.** Resolve it against the address you called, as `nextPage` does. Behind a proxy that strips a path prefix it lacks that prefix too; then send the id of the last instance as `after` yourself ([Link targets](../../http/10-responses.md#list-replies)).

## See also

- [`@spinajs/workflow-http` README](../README.md)
- [Operations](../../workflow/05-operations.md) in workflow
- [Steps and replay](../../workflow/01-steps-and-replay.md) in workflow
- [Make a create route safe to retry](../../http/recipes/07-make-create-safe-to-retry.md) in http
