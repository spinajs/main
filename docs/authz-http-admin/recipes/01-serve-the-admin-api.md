# Serve the admin API and decide who may use it

Installing `@spinajs/authz-http-admin` mounts the admin routes under `/authz`. The routes only require a signed-in caller: what each caller may read or change comes from roles that grant `authz:*` permissions at a scope. This recipe sets up an access admin for the whole app and a project admin who manages the members of one project only.

## When to use

- An admin screen, a support tool or a provisioning script must manage roles over HTTP.
- Project or org owners should manage their own members, and nobody else's.

## What you need

- Packages: `@spinajs/authz-http-admin`, `@spinajs/authz-http`, `@spinajs/authz-rbac`; `@spinajs/authz-abac` only for the policy routes.
- Signed-in callers: an authn package such as [`@spinajs/authn-http`](../../authn-http/README.md) and the principal middleware of authz-http ([Principal resolution](../../authz-http/03-principal-resolution.md)).
- `'RbacModel'` in `authz.models` and the RBAC migrations applied ([Wiring the model](../../authz-rbac/README.md#wiring-the-model), [Database storage](../../authz-rbac/02-database-storage.md)).

## Steps

1. Install the package. Its config adds its controllers folder to `system.dirs.controllers`, so the app serves the routes from the next start.

```sh
npm install @spinajs/authz-http-admin
```

2. Declare the admin permissions, give them to roles and configure the admin API. The core registers no `authz:*` permission, so a caller holds none of them until you grant one.

```ts sample
// Resource types where the admin permissions are checked; `$global` is always allowed.
const ADMIN_TYPES = ['project'];

const config = {
  authz: {
    models: ['RbacModel'],
    permissions: {
      'project:read': {},
      'project:edit': {},
      'authz:assignments.read': { types: ADMIN_TYPES },
      'authz:assignments.manage': { types: ADMIN_TYPES },
      'authz:holders.read': { types: ADMIN_TYPES },
      'authz:links.read': { types: ADMIN_TYPES },
      'authz:links.manage': { types: ADMIN_TYPES },
    },
    rbac: {
      roles: {
        viewer: { scopeTypes: ['project'], grants: ['project:read'] },
        editor: { extends: ['viewer'], scopeTypes: ['project'], grants: ['project:edit'] },
        // Extends editor so the guard lets a project admin grant viewer and editor.
        'project.admin': { extends: ['editor'], scopeTypes: ['project'], grants: ['authz:assignments.*', 'authz:holders.read', 'authz:links.*'] },
        'access.admin': { scopeTypes: ['$global'], grants: ['authz:*', 'project:*'] },
      },
    },
    admin: {
      backend: 'DbAuthzAdminBackend',
      guard: { privilegedPermission: 'authz:assignments.manage' },
    },
    http: {
      admin: {
        basePath: 'internal/authz',
        rateLimit: { writes: { limit: 300 } },
      },
    },
  },
};

export default config;
```

3. Create the first access admin with the authz-rbac CLI. It runs as `SYSTEM`, so no admin is needed to make the first one.

```sh
npx spinajs authz:assign user:1 access.admin
```

4. From then on, admins manage access over HTTP. Check the setup by listing who holds `access.admin`, signed in as that first admin:

```ts sample
interface AssignmentRow {
  id: string;
  subject: { type: string; id: string };
  role: string;
  scope: { type: string; id?: string };
}

export async function accessAdmins(baseUrl: string, bearer: string): Promise<string[]> {
  const res = await fetch(`${baseUrl}/internal/authz/assignments?role=access.admin`, { headers: { Authorization: `Bearer ${bearer}` } });
  const body = (await res.json()) as { items?: AssignmentRow[]; error?: { code: string } };
  // 403 forbidden: the caller lacks authz:assignments.read at $global.
  if (res.status !== 200) throw new Error(`listing refused: ${res.status} ${body.error?.code}`);
  return body.items!.map((row) => `${row.subject.type}:${row.subject.id}`);
}
```

## How it works

```mermaid
sequenceDiagram
  participant C as Admin client
  participant P as IsAuthenticated
  participant H as AuthzAdminController
  participant A as AuthzAdmin
  participant G as DefaultAdminGuard
  C->>P: POST /internal/authz/assignments
  P-->>C: 401 when nobody is signed in
  P->>H: route
  H->>A: execute(caller, [assignment.grant])
  A->>A: authz:assignments.manage at the body scope, fresh
  A-->>C: 403 forbidden when the caller lacks it
  A->>G: escalation, self-lockout, last holder
  G-->>C: 403 escalation and other refusals
  A-->>C: 200 results
```

- The controller carries one policy, `IsAuthenticated`. A signed-in caller with no `authz:*` permission reaches the route and gets `403 forbidden` from `AuthzAdmin`, so mounting the routes opens nothing by itself.
- `AuthzAdmin` checks the permission of each command at the command's scope. `project.admin` held at `project:p1` manages assignments at `project:p1` and nothing else. `access.admin` at `$global` manages them everywhere.
- `DefaultAdminGuard` (set by authz-rbac's config) refuses a grant of a role whose permissions the caller does not hold: a project admin can grant `viewer`, `editor` and `project.admin`, but never `access.admin`.
- `privilegedPermission` names what self-lockout and last-holder protect. Here no admin can revoke their own `authz:assignments.manage`, and the last `$global` holder cannot be removed.
- `authz.http.admin.basePath` moves every admin route together; the app's route prefix (`http.controllers.route.prefix`) still applies in front of it.
- The write routes carry a rate limit per principal: `writes` (120 per 60 s by default, 300 here) and `commands` (60 per 60 s). The `GET` routes have none.

Full route table and permissions per route: [Admin routes](../01-admin-routes.md). The guard rules: [Admin guard](../../authz-rbac/09-admin-guard.md).

## Variations

- **Reuse your own permission names.** Map admin commands to permissions the app already has instead of granting `authz:*`; the mapping can depend on the scope type:

```ts
authz: {
  admin: {
    permissions: {
      'assignment.*': { project: 'project:members.manage' },
      'list.assignments': { project: 'project:members.read' },
    },
  },
},
```

- **One admin API per tenant domain.** `authz.http.admin.domain` names the domain whose `AuthzAdmin` the routes use (default `root`); an `AuthzDomainResolver` can pick it per request ([Per-request domains](../../authz/05-domains.md#per-request-domains)).
- **Keep an owner on every project.** `authz.admin.guard.keepHolders: [{ role: 'project.admin', scopeType: 'project' }]` refuses removing the last live `project.admin` of a project ([Admin guard](../../authz-rbac/09-admin-guard.md#configuration)).
- **Bulk provisioning.** A provisioning job with its own principal needs a higher `writes` limit, or sends its changes as batches of up to `authz.admin.maxBatch` commands to `POST /internal/authz/commands` ([Command batches](../02-command-batches.md)).

## Pitfalls

- **Undeclared admin permissions.** A `holders` or `assignments` check at a `project` needs `authz:holders.read` and `authz:assignments.read` declared with `types` that include `project`. The default type of `authz:holders.read` is `authz`, which no scope has.
- **No guard, no writes.** Without `authz.admin.guard.service` every write fails with `AuthzConfigError`. authz-rbac's config sets `DefaultAdminGuard`; keep it unless you register your own guard.
- **`MemoryAuthzAdminBackend` in production.** It is the default and keeps idempotency keys and versions in one process. Set `authz.admin.backend: 'DbAuthzAdminBackend'`.
- **Several instances.** Rate limits count per process with the default `MemoryThrottleStore`; register a shared `ThrottleStore` ([Throttling](../../http/18-throttling.md)).
- **A changed `basePath` and the API document.** Pass the same value to `describeAuthzAdminDocument` ([Publish the admin routes in your OpenAPI document](04-document-the-admin-api.md)).

## See also

- [Admin routes](../01-admin-routes.md)
- [Rate limits](../08-rate-limits.md)
- [AuthzAdmin: permissions and configuration](../../authz/10-authz-admin.md#permissions)
- [Roles and permissions](../../authz-rbac/03-roles-and-permissions.md) in authz-rbac
- [Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md) in the authz recipes
