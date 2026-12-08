# Tenants in authz

`@spinajs/tenancy-orm/authz` connects tenancy to `@spinajs/authz`: a tenant is the resource `tenant:<id>`, roles are
given inside a tenant, and entering a tenant is the permission `tenant:enter`.

```ts
import '@spinajs/tenancy-orm';
import '@spinajs/tenancy-orm/authz';
```

`@spinajs/authz` and `@spinajs/authz-orm` are optional peers of `@spinajs/tenancy-orm`: install them when you import
the entry.

## Roles and permissions

`@spinajs/tenancy-orm` ships them as configuration (a package config file), so they exist whether or not the entry is
imported; nothing holds them until you assign them at a `tenant` scope. Change or extend them in your own configuration
like any role.

| Role | Grants | Assignable at |
| --- | --- | --- |
| `tenant.member` | `tenant:enter` (a subject set: its holders can be assigned as a group) | `tenant` |
| `tenant.admin` | `tenant.member`, `tenant:members.add`, `tenant:members.remove`, `tenant:settings.manage` | `tenant` |
| `tenant.owner` | `tenant.admin`; the last owner of a tenant cannot be removed | `tenant` |

At a `tenant` scope `AuthzAdmin` checks a grant with `tenant:members.add`, any other assignment or set change with
`tenant:members.remove`, and a scope attribute change with `tenant:settings.manage`.

```ts
await authz.admin().execute(owner, [{ kind: 'assignment.grant', subject: { type: 'user', id: 'u7' }, role: 'tenant.admin', scope: { type: 'tenant', id: 'acme' } }], { reason: 'onboarding' });
```

A role held at `tenant:acme` gives nothing at `tenant:globex`: a `tenant.admin` of acme cannot add members to globex.

## Who may enter a tenant

Importing the entry registers `AuthzTenantAccess`, and `@spinajs/tenancy` uses it when `tenancy.access` is unset:
`canEnter(principal, tenant)` is `can(principal, 'tenant:enter', { type: 'tenant', id })` in the domain
`authz.orm.domain` names (default `root`). `principal.attributes.tenants` is no longer read; set
`tenancy.access: 'PrincipalAttributeTenantAccess'` to keep that rule.

- A principal that holds `tenant:enter` at another tenant only, or no tenant role at all, is refused
  (`TenantUnavailable` with `reason: 'forbidden'` from `admitTenant`).
- `canEnter` refuses a forged `system` principal (a copy of `SYSTEM`) and `UNATTENDED`. `admitTenant` asks it only for
  an authenticated principal. For anonymous and `UNATTENDED` callers it asks `admitsVisitor`, which `AuthzTenantAccess`
  does not override: they are admitted to an active tenant without an authz call. Extend `AuthzTenantAccess` and
  override `admitsVisitor` to close a tenant to them
  ([Tenant admission and access](../tenancy/04-admission-and-access.md#tenantaccess-custom-implementation)).
- `SYSTEM` enters every tenant: authz allows it everything, by identity. The attribute rule refused it.
- A role whose grants match `tenant:enter` by glob (`*`, `tenant:*`, `*:enter`) gives entry wherever it is held. Held at
  `$global`, that is every tenant, and `tenantsOf` lists all of them. Narrow such roles, or deny `tenant:enter`.
- A configuration error (for example `authz.orm.domain` names a domain that does not exist) makes `canEnter`,
  `admitTenant` and `tenantsOf` reject. A fault of the assignment store refuses instead: `canEnter` is `false`,
  `admitTenant` throws `forbidden` and `tenantsOf` lists nothing. Once the store answers again, access returns.
- `canEnter` answers authz only and does not read the tenant state; `admitTenant` and `tenantsOf` admit and list active
  tenants only.
- A revoke through `AuthzAdmin` takes effect at once. A change that does not reach this process's change bus (another
  node without a shared bus, a direct database edit) takes up to `authz.cache.ttlSeconds` (60 s by default). A suspended
  tenant is admitted by `admitTenant` until `tenancy.registryCacheMs` (5 s by default) passes.
- Import the entry before the first `admitTenant()`, `tenantAccess()` or `tenantRegistry()` call: `@spinajs/tenancy`
  picks the access check once per container.

## A tenant switcher

```ts
import { tenantsOf } from '@spinajs/tenancy-orm/authz';

const tenants = await tenantsOf(principal);   // the active tenants it may enter, in registry order
```

`tenantsOf` checks every active tenant of the registry, 100 per `checkAll` call. A tenant that is not active is never
listed, even by a registry that ignores the state filter.

## Loads by key and the authz guard

Inside a tenant, `Contract.where('Id', 7).first()` reaches the database as `(Id = 7) AND tenant_id = 'acme'`. The entry
registers `TenantGuardConfinement`, which tells the authz guard about the tenant predicate, so such a load counts as a
single-object load as it does outside tenancy. A select joined by `orWhere` or with any other condition is flagged as
before, and so is a negated group: `Contract.query().whereNot(function () { this.where('Id', 7); }).where('tenant_id', 'acme')`
reads every contract of acme but one.

## Queued jobs

A job with `@Job({ runAs: 'initiator' })` emitted inside a tenant runs only while its initiator may still enter that
tenant. Otherwise it fails for good with the reason `tenant_forbidden` (`TenantInitiatorQueueHook` of
`@spinajs/tenancy/queue`). A job `SYSTEM` emitted is not asked.

The process that handles the job asks its own `TenantAccess`. Import `@spinajs/tenancy-orm/authz` in every process that
handles jobs. With `PrincipalAttributeTenantAccess` the initiator is refused unless an `InitiatorPrincipalFactory`
reloads the user: `@spinajs/authz-queue` rebuilds the initiator from the job's stamp, which carries no attributes.
## Rebuilding the ancestor table

`authz:ancestors-rebuild` and `authz:ancestors-verify` of `@spinajs/authz-orm` compute the whole
`authz_resource_ancestor` table from the resource tables. Run them across all tenants:

```sh
npx spinajs authz:ancestors-rebuild contract --all-tenants "ancestor repair"
```

With `--tenant <id>` both are refused before they start (`InvalidOperation`, "... Run it with --all-tenants <reason>,
not --tenant"): inside one tenant they would read that tenant's rows only and take every other tenant's links for
stale. With neither option, a type whose model is a tenant model stops at its first read with `TenantRequired`.

On PostgreSQL with row level security (`rls: true`), the all-tenants scope sees the rows of those tables only when the
command connects as the bypass role (`tenancy.orm.rlsBypassRole`, see [Row level security](06-row-level-security.md)).
As another role every read is empty: run the rebuild as the bypass role.

The check is a `CliCommandHook` the CLI loads from this package's `lib/authz/cli` (listed in `system.dirs.cli`), in
every CLI process that has `@spinajs/tenancy-orm`, whether or not it imports `@spinajs/tenancy-orm/authz`. Without
`@spinajs/tenancy-orm` nothing filters the rebuild's reads by tenant, and nothing is refused. A rebuild started from
code (`new AncestorsRebuildCommand().execute()`) inside `runInTenant()` is not refused: call it outside a tenant scope.

## Member lists stay in their tenant

`@spinajs/tenancy-orm` sets `authz.rbac.setsWithin: ['tenant']`. A subject set whose scope lies in a tenant (the members
of `tenant:acme`, or of a model that lies in acme) can be given a role only at acme or below it. Anywhere else, `$global`
included, `AuthzAdmin` refuses the grant with `forbidden` (field `subject.set.scope`), for every actor including `SYSTEM`.
A set outside every tenant (a `$global` set) can be given a role in any tenant.

A set whose object authz does not know yet (the row is not written, so it lies under no tenant authz can see) is
refused too, and so is a grant at an object authz does not know: insert the object first, then grant its set or grant at
it. `@spinajs/teams` writes a new group's or sub-team's row before it links the member set.

```ts
await authz.admin().execute(adminOfGlobex, [{ kind: 'assignment.grant', subject: { set: { role: 'tenant.member', scope: { type: 'tenant', id: 'acme' } } }, role: 'tenant.member', scope: { type: 'tenant', id: 'globex' } }], { reason: 'partner access' });
// [{ ok: false, error: { code: 'forbidden', field: 'subject.set.scope', … } }]
```

To let people of a partner tenant in, give them the role one by one, or use a set at `$global`.

## `authz:verify`

When the policy states the rule above (`setsWithin: ['tenant']` on the role relations, which this package's
configuration gives every app that installs it), `authz:verify` also checks `isolated('tenant', { except: ['public'] })`:
a principal whose roles all sit inside one tenant reaches nothing in another. It holds because of that rule. A grant
to everyone (`user:*`) reaches every principal by definition, so the default excuses it. Because every RBAC role
relation admits `user:*`, the policy cannot show whether anyone made such a grant inside a tenant: `never(public, P)`
is violated for every permission a role grants. Find grants to `user:*` at tenant scopes among the stored
assignments. `public` also matches an anyone term (an ABAC permit to everyone): the default reports each permission
one reaches as not decided (`AZV003`) and does not search it. State your own `isolated('tenant', …)` in the
assertions file to list the holders that may cross (support staff at `$global`); it replaces the default. List
`'public'` in it too, as the default does, or every role is a counterexample:
`isolated('tenant', { except: ['public', 'role:support@$global'] })`. A policy that only has a type named `tenant`, without the rule, gets no default.
The default runs only for an app that has an assertions file (`authz:verify` needs one to run), and the output lists
it as `isolated(tenant, except public)`.
