# @spinajs/workflow-http

The HTTP API of [`@spinajs/workflow`](../workflow/README.md). Install it next to the workflow package; its
controller mounts at `workflow/instances`.

| Route | Permission | What |
| --- | --- | --- |
| `GET /workflow/instances` | `workflow:read` | page of instances; `workflow`, `status=running,waiting`, `limit` (≤ 500), `after`; answers `{ items, next }` |
| `GET /workflow/instances/:id` | `workflow:read` | the instance, its journal rows and pending signals |
| `GET /workflow/instances/:id/payload` | `workflow:read-payload` | the same, with the input, the result and every error in full |
| `POST /workflow/instances` | `workflow:manage` | `{ workflow, input?, id?, version? }`; 201 created, 200 when `id` existed, 409 when `id` belongs to another workflow, or a start with the same `id` committed concurrently inside a transaction that cannot see it (`WorkflowStartConflict`: retry the start) |
| `POST /workflow/instances/:id/signals/:name` | `workflow:signal` | `{ payload?, dedupKey? }`; 202 `{ accepted, reason? }`; 403 when the waiting step refuses the signer |
| `POST /workflow/instances/:id/cancel` | `workflow:manage` | `{ reason? }`; 202 with the instance |
| `POST /workflow/instances/:id/retry` | `workflow:manage` | 202 with the instance; 409 when it is not failed, passed its deadline, or changed while it was being retried |

Every answer but the payload route's leaves out what the workflow itself carries: the input, the result, and of an
error everything except its name, its message and the step it came from. Signal payloads are never returned. The
permissions apply to every workflow; there is no permission per workflow. They are checked at `$global`, so a role
holds them only when it is assigned at the global scope; a role held in one org, or a token limited to one, gets 403.
`workflow:signal` is the exception: it is checked on its type, so an approver whose role is held in one org can answer
a wait, and the wait's own permission decides ([permissioned waits](../workflow/02-timers-and-signals.md#permissioned-waits)).
A wait without a permission therefore takes a signal from such an approver too, and from a caller whose
`workflow:signal` holds only on a condition, such as a relation grant (`owner`) at `$global`.

With `@spinajs/tenancy/workflow` the instances of another tenant than the request's stay out of reach. A role held at
`tenant:<id>` does not pass these checks, also not for that tenant's own instances; a role assigned at the global scope
passes them in every tenant the operator can enter.

A signal is stamped with the caller (`principalKey`). A permissioned wait checks that principal when the signal is
sent, if it is already pending, and again when it consumes the signal
([permissioned waits](../workflow/02-timers-and-signals.md#permissioned-waits)), so a signal can need both
`workflow:signal` on the route and the wait's own permission. A credential restricted below its identity (a
scoped token, a delegation, an impersonation, a share link) is refused with 403, because the stamp would carry the
full identity. So is a `system`, `unattended` or `anonymous` principal. The package config declares the four
permissions and an `admin.workflow` role for `@spinajs/authz-rbac`.

## Recipes

Task-by-task guides with working code: [workflow-http recipes](recipes/README.md).
