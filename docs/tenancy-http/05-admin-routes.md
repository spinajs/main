# Admin routes

```ts
import '@spinajs/tenancy-http/admin';   // mounts TenantsAdmin under /tenants
```

The subpath needs `@spinajs/authz`, `@spinajs/authz-http` and `@spinajs/tenancy-orm` (optional peers of this package):
the routes act through `TenantLifecycle`, `TenantDomainService`, `TenantSettingsService` and `TenantMembership` of
`@spinajs/tenancy-orm`, and every route is guarded by `@Access`.

| Route | Needs |
|---|---|
| `GET /tenants?after=&limit=` | `tenant:read` at the global scope |
| `GET /tenants/:tenant` | `tenant:enter` at `tenant:<tenant>` |
| `POST /tenants` `{ "id", "slug"?, "name"?, "domains"?, "settings"? }` | `tenant:create` at the global scope |
| `POST /tenants/:tenant/suspend` `{ "reason" }`, `/resume`, `/migrate` | `tenant:suspend`, `tenant:resume`, `tenant:migrate` at the global scope |
| `POST /tenants/:tenant/export` `{ "fs", "path" }` | `tenant:export` at the global scope |
| `POST /tenants/:tenant/delete` `{ "reason", "confirm": "<tenant>", "keepExport"? }` | `tenant:delete` at the global scope |
| `PUT /tenants/:tenant/domains` `{ "domains" }` | `tenant:settings.manage` at the global scope |
| `PUT /tenants/:tenant/settings` `{ "path", "value" }`, `DEL /tenants/:tenant/settings?path=` | `tenant:settings.manage` at `tenant:<tenant>` |
| `POST /tenants/:tenant/members` `{ "type", "id" }`, `DEL /tenants/:tenant/members/:type/:member` | `tenant:members.add` / `tenant:members.remove` at `tenant:<tenant>` |

The routes run with no tenant scope (`@NoTenant()`): they name the tenant they act on. The lifecycle permissions
(`tenant:read` to `tenant:delete`) are checked at the global scope, and no role grants them by default: give them to
a role of the platform's operators and assign that role at the global scope. A role that holds one of them at a
single tenant passes none of these routes, also not for its own tenant. The host names of a tenant are the
platform's to hand out: `PUT /tenants/:tenant/domains` needs `tenant:settings.manage` at the global scope.

```json
{ "authz": { "rbac": { "roles": { "platform.operator": { "scopeTypes": ["$global"], "grants": ["tenant:read", "tenant:create", "tenant:suspend", "tenant:resume", "tenant:migrate", "tenant:export", "tenant:delete", "tenant:settings.manage"] } } } } }
```

A deletion needs a suspended tenant, a `reason`, and `confirm` repeating the tenant id; a body without them is
refused before the lifecycle is called. The deletion takes no `leaveBridges` over HTTP: leave a bridge with
`spinajs tenant:delete --leave-bridge` (see [Tenant commands](../tenancy-orm/09-admin-cli.md)).

The member routes act as the caller: the authz admin checks that the caller may change the members of that tenant.
With `@spinajs/tenancy-orm/teams` imported, removing a member also takes it out of the tenant's teams and groups.
