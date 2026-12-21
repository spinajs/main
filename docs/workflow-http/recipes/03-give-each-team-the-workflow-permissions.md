# Give each team the workflow permissions it needs

`@spinajs/workflow-http` guards its routes with four permissions. Split them across roles so support staff can see what a workflow is doing, operators can start, cancel and retry instances, and only auditors read the data the workflows carry.

## When to use

- Several teams use the workflow API, and not all of them may change instances.
- Workflow inputs and results hold personal or financial data that most readers must not see.

## What you need

- Packages: `@spinajs/workflow-http`, `@spinajs/authz`, `@spinajs/authz-rbac`, `@spinajs/authz-http`
- The RBAC stores set up ([Database storage](../../authz-rbac/02-database-storage.md)) and signed-in users.

## Steps

1. Know what each permission opens. The package config declares all four, so you only grant them:

| Permission | Routes | Shows or does |
| --- | --- | --- |
| `workflow:read` | `GET /workflow/instances`, `GET /workflow/instances/:id` | status, journal rows, pending signals; of an error only `name`, `message` and `step` |
| `workflow:read-payload` | `GET /workflow/instances/:id/payload` | the same, plus the input, the result and every error in full (`stack`, `details`) |
| `workflow:signal` | `POST /workflow/instances/:id/signals/:name` | sends a signal, stamped with the caller |
| `workflow:manage` | `POST /workflow/instances`, `.../:id/cancel`, `.../:id/retry` | starts, cancels and retries instances |

2. Define one role per team. The package config also adds `admin.workflow` (all four permissions, not assignable) and makes the `admin` role extend it, so administrators need nothing more.

```ts
// config/authz.ts
export default {
  authz: {
    models: ['RbacModel'],
    rbac: {
      roles: {
        'workflow.viewer': { description: 'Support: follow instances', grants: ['workflow:read'] },
        'workflow.operator': { description: 'On-call: start, cancel, retry', extends: ['workflow.viewer'], grants: ['workflow:manage', 'workflow:signal'] },
        'workflow.auditor': { description: 'Read inputs and results', extends: ['workflow.viewer'], grants: ['workflow:read-payload'] },
      },
    },
  },
};
```

3. Assign the roles. From the command line for the first users, through `AuthzAdmin` or the admin HTTP API in app flows ([Assigning roles](../../authz-rbac/04-assigning-roles.md)):

```sh
npx spinajs authz:assign user:5f0c2a7e-0d4b-4a3e-9c1f-2b8d7e6a1c90 workflow.operator
# temporary access for an incident review, ends at UTC midnight
npx spinajs authz:assign user:9b1d3c44-7a2e-4f60-8d15-6c0e2b9f4a71 workflow.auditor -e 2026-12-20
```

4. Check what a role gets. `authz:check-config --explain-role` lists the effective grants, inherited ones included:

```sh
npx spinajs authz:check-config --explain-role workflow.auditor
```

## How it works

- Each route carries one `@Access(...)` with one of the four permission constants (`WORKFLOW_READ`, `WORKFLOW_READ_PAYLOAD`, `WORKFLOW_SIGNAL`, `WORKFLOW_MANAGE`, exported by the package). No sign-in answers 401, a missing permission 403 ([Protecting routes](../../authz-http/01-protecting-routes.md)).
- The summary routes build their answer with `summaryOf()` and `overviewOf()`. They copy the error fields by name, so a field added to an error later stays hidden. Signal payloads are returned by no route.
- The checks run at `$global`, so a role passes when it is assigned at the global scope (no `-s`). In a request inside a tenant they run at that tenant: `-s tenant:acme` gives a role in acme only, and a global role passes in every tenant the operator can enter. Across all tenants (`@AllTenants(reason)`) they run at `$global`. With no tenant `workflow:signal` is checked on its type, so per-org approvers keep it in their scoped role. There is no permission per workflow.

## Variations

- **A backend service starts workflows.** Give a fixed service principal its roles in config with `authz.rbac.serviceRoles`, for example `{ 'service:billing': ['workflow.operator'] }` ([Assigning roles](../../authz-rbac/04-assigning-roles.md)); how the service signs in is in [Principal sources](../../authz-http/04-principal-sources.md).
- **Hide buttons in the UI.** `POST /user/access/checks` of `@spinajs/authz-http` tells the client which of the four permissions the caller holds; ask on `{ type: 'tenant', id }` inside a tenant, else on `$global`, and for `workflow:signal` on its type ([Client access API](../../authz-http/07-client-access-api.md)).
- **Use the permission constants in your own code**, for example in a dashboard controller of your app. `health()` covers the instances of every tenant, so the sample checks at `$global`, also inside a tenant:

```ts sample
import { GLOBAL } from '@spinajs/authz';
import { Access } from '@spinajs/authz-http';
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { WorkflowService } from '@spinajs/workflow';
import { WORKFLOW_READ } from '@spinajs/workflow-http';
import { Autoinject } from '@spinajs/di';

@BasePath('ops/workflows')
export class WorkflowHealthController extends BaseController {
  @Autoinject(WorkflowService)
  protected Workflows: WorkflowService;

  // versions that unfinished instances still need but no deployed class declares
  @Get('health')
  @Access(WORKFLOW_READ, { resource: () => GLOBAL })
  public async health() {
    return new Ok(await this.Workflows.health());
  }
}
```

## Pitfalls

- **`workflow:manage` does not include reading payloads.** An operator who must see the input to decide on a retry needs `workflow:read-payload` too.
- **`workflow:read-payload` alone opens the payload route.** It does not need `workflow:read`, so a role with only `read-payload` reads full instances by id. Grant it on top of `workflow:read`, as `workflow.auditor` does.
- **`admin.workflow` cannot be assigned.** Assign `admin`, or a role of your own that `extends` it.
- **`workflow:signal` is not the last word.** A permissioned wait checks its own permission when the signal is sent, if it is already pending, and again when it consumes the signal ([Let users answer a waiting workflow over HTTP](02-let-users-answer-a-waiting-workflow.md)).

## See also

- [Roles and permissions](../../authz-rbac/03-roles-and-permissions.md) in authz-rbac
- [CLI commands](../../authz-rbac/13-cli-commands.md) in authz-rbac
- [Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md) in authz
- [Guard routes with policies and route middlewares](../../http/recipes/03-guard-routes-with-policies-and-middlewares.md) in http
