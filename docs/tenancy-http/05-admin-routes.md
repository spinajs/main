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
| `GET /tenants/:tenant` | `tenant:enter` or `tenant:read` at `tenant:<tenant>`; `tenant:read` held at the global scope holds there too |
| `POST /tenants` `{ "id", "slug"?, "name"?, "domains"?, "settings"? }` | `tenant:create` at the global scope |
| `POST /tenants/:tenant/suspend` `{ "reason" }`, `/resume`, `/migrate` | `tenant:suspend`, `tenant:resume`, `tenant:migrate` at the global scope |
| `POST /tenants/:tenant/export` `{ "fs", "path" }` | `tenant:export` at the global scope |
| `POST /tenants/:tenant/delete` `{ "reason", "confirm": "<tenant>", "keepExport"? }` | `tenant:delete` at the global scope |
| `PUT /tenants/:tenant/domains` `{ "domains" }` | `tenant:settings.manage` at the global scope |
| `PUT /tenants/:tenant/settings` `{ "path", "value" }`, `DELETE /tenants/:tenant/settings?path=` | `tenant:settings.manage` at `tenant:<tenant>` |
| `POST /tenants/:tenant/members` `{ "type", "id" }`, `DELETE /tenants/:tenant/members/:type/:member` | `tenant:members.add` / `tenant:members.remove` at `tenant:<tenant>` |

The routes run with no tenant scope (`@NoTenant()`): they name the tenant they act on. The lifecycle permissions
(`tenant:read` to `tenant:delete`) are checked at the global scope, and no role grants them by default: give them to
a role of the platform's operators and assign that role at the global scope. A role that holds one of them at a
single tenant passes none of these routes, also not for its own tenant; only `GET /tenants/:tenant` takes `tenant:read`
at the tenant it reads, and since a grant at the global scope holds at every tenant, an operator reads any one tenant
without being its member. Neither does a grant that holds only on a condition (a relation such as `owner`, an ABAC
condition on the tenant): at the global scope only an unconditional grant passes. The host names of a tenant are the platform's to hand out: `PUT /tenants/:tenant/domains` needs `tenant:settings.manage` at the global scope.

`GET /tenants` answers the tenants in the order of their ids, 50 of them unless `limit` says otherwise. `limit` is a
whole number from 1 to 100; any other value answers 400. A full page links the next one, which starts after its last id;
a page with fewer rows is the last and has no `Link` ([list replies](../http/10-responses.md#list-replies)). The list has
no total, so a last page that is exactly full links one empty page. The link is a path without a host: resolve it against
the address you called (`new URL(link, res.url)`). Behind a proxy that strips a path prefix, it lacks that prefix.

```http
GET /tenants?after=acme&limit=2

HTTP/1.1 200 OK
Link: </tenants?after=initech&limit=2>; rel="next"

[{ "id": "globex", ... }, { "id": "initech", ... }]
```

`GET /tenants/:tenant` returns `settings` only to a caller who holds `tenant:settings.manage` at that tenant or
`tenant:read` at the global scope; any other caller gets the record without them. The routes expect tenancy-orm's
tenant registry: `GET /tenants/:tenant` reads `tenantRegistry()` and `GET /tenants` reads the tenant table, so with
another registry the two can disagree.

```json
{ "authz": { "rbac": { "roles": { "platform.operator": { "scopeTypes": ["$global"], "grants": ["tenant:read", "tenant:create", "tenant:suspend", "tenant:resume", "tenant:migrate", "tenant:export", "tenant:delete", "tenant:settings.manage"] } } } } }
```

Every body is checked against its schema (`CreateTenantBody`, `SuspendTenantBody`, `ExportTenantBody`,
`DeleteTenantBody`, `SetTenantDomainsBody`, `SetTenantSettingBody`, `AddTenantMemberBody`, exported by the
subpath) before the route runs, and a body that does not match answers 400: a missing or blank text, a field the
schema does not name, `domains` that is not a list of texts, `keepExport` that is not a boolean. `PUT
/tenants/:tenant/domains` needs `domains` (`[]` removes every host name), and `DELETE /tenants/:tenant/settings`
needs `path`.

A deletion needs a suspended tenant, a `reason`, and `confirm` repeating the tenant id; a body without them is
refused before the lifecycle is called. Deleting or resuming a tenant that is not suspended answers 409, and a
tenant the registry does not know answers 404. Every route that changes a tenant answers 409 when the lifecycle refuses
the state of the tenant or another operation of it is running (`TenantStateConflict` of `@spinajs/tenancy-orm`, which
`@spinajs/tenancy-http/admin` exports too): suspending a suspended tenant, migrating, exporting or changing the domains
or settings of a deleted one, provisioning an id a deletion holds. The 409 is a problem document, as for a
duplicate id: `{ "title": "Tenant State Conflict", "status": 409, "detail": "<the refusal>" }`. Importing
`@spinajs/tenancy-http/admin` maps the class for every route of the application, not only the admin routes. The deletion takes no `leaveBridges` over HTTP: leave a bridge with
`spinajs tenant:delete --leave-bridge` (see [Tenant commands](../tenancy-orm/09-admin-cli.md)).

The member routes act as the caller: the authz admin checks that the caller may change the members of that tenant.
A change it refuses answers `{ "error": { "code", "message", "field"? } }` with the
[status of its code](../authz-http/01-protecting-routes.md#refused-admin-commands): 403 for a refusal (for example a
tenant admin removing a tenant owner, or an action hook that refuses), 404, 409, or 500 when a hook crashed.
With `@spinajs/tenancy-orm/teams` imported, removing a member also takes it out of the tenant's teams and groups.
