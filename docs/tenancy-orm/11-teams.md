# Teams inside tenants

`@spinajs/tenancy-orm/teams` puts the teams, groups and invitations of `@spinajs/teams` inside tenants. It imports
`@spinajs/tenancy-orm/authz` too.

```ts
import '@spinajs/tenancy-orm';
import '@spinajs/tenancy-orm/teams';
```

```json
{ "teams": { "tenancy": true } }
```

With `@spinajs/tenancy` imported, `teams.tenancy` must be set: `false` keeps teams global, `true` needs this entry.
Any other combination fails the authz domain boot.

Import this entry, not only `@spinajs/tenancy-orm/authz`, in the file of your `system.dirs.cli` folder as well: the
team models become tenant models only here, and without it `authz:ancestors-rebuild` sees no tenant parent of `team`
and `group` and stops.

## What changes

- `Team`, `Group`, `TeamInvitation` and `TeamInvitationUse` are tenant models on the column `tenant_id`: every team
  operation needs a tenant scope (`TenantRequired` otherwise) and sees that tenant's rows only. A team of another tenant
  is "not found": `@spinajs/teams-http` answers it as a team that does not exist, also to a member of both tenants
  who sends the other tenant's header.
- A slug is unique per tenant: two tenants can each have a team `sales`.
- A root team hangs under its tenant in authz, so a role held at `tenant:<id>` reaches every team of the tenant, and
  `team:create` for a root team is checked at the tenant. `tenant.admin` holds it.
- A team can move only under a team of the same tenant: a team of another tenant is not found.
- `purgeDue()` purges the deleted teams of the current tenant: run it per tenant (`forEachTenant`).
- `POST /teams` of `@spinajs/teams-http` checks `team:create` for a root team at the request's tenant.

## The migration

`TeamsTenancy_2026_12_01_00_00_00` (connection `default`, registered by the entry) adds a nullable `tenant_id` to the
four tables, indexes it, and replaces the unique `teams.slug` with a unique `(tenant_id, slug)`. It drops the unique
key over `teams.slug` with the schema builder (`alterTable('teams', (t) => t.dropUnique(['slug']))`), whatever the
database named it; on sqlite the driver rebuilds `teams` for that. It cannot be undone. Teams that existed before belong to no tenant and are
seen by none; give them their tenant with one statement per tenant, for example:

```sql
UPDATE teams SET tenant_id = 'acme' WHERE tenant_id IS NULL;
UPDATE groups SET tenant_id = 'acme' WHERE tenant_id IS NULL;
UPDATE team_invitations SET tenant_id = 'acme' WHERE tenant_id IS NULL;
UPDATE team_invitation_uses SET tenant_id = 'acme' WHERE tenant_id IS NULL;
```

`groups` is a reserved word on MySQL 8: quote it there (`` UPDATE `groups` ... ``).

With several tenants, name the teams of each (`WHERE id IN (...)`) and give a group, an invitation and a use the tenant
of its team. The statements change no authz data: the members of such a team hold no `tenant.member` yet, so assign it
to them, and the rows have no tenant ancestor until the ancestor table is rebuilt for `team`, `group` and every type
below a team.

The column is nullable because teams writes rows as model instances; the tenancy middleware sets it on every insert,
and no statement can change it afterwards.

The migration runs outside the transaction the migration service may wrap it in (`transaction = false`) and makes
its changes in `connection.Transactions.schemaChange()`, which on sqlite turns enforced foreign keys off around the
rebuild of `teams` and checks them before the commit. If any statement fails, nothing changes, except on MySQL, which
commits each schema statement: there the statements before the failing one stay, and you finish or undo them by hand.

On sqlite the rebuild keeps the columns, indexes and triggers your app added to `teams`. A view, or a trigger of
another table, that names `teams` makes the rebuild fail: the migration then throws `NotSupported` naming them and
changes nothing. Drop them first and create them again after it. On every engine it fails first, changing nothing,
when `teams` has no unique key over `slug`.

The file is `src/teams/migration.ts`, outside `src/migrations/`, so that only this entry loads it: a process started in
the package folder scans `src/migrations/` and would alter team tables that do not exist. A check in `up()` cannot
replace that, since a skipped migration counts as applied and would never run once the app adds teams.

## Joining a team joins its tenant

Membership of a tenant is explicit: `tenant.member` at `tenant:<id>`. Giving a principal a role at a team or a group of
the tenant through `@spinajs/teams` (`addTeamMember`, `addGroupMember`, `setTeamRole`, `grant`,
`transferOwnership`, the owner of `createTeam`, or an accepted invitation) also grants `tenant.member` when the
principal holds no tenant role, in the same batch as the role. Bringing someone new into the tenant this way needs
`team:members.admit` at the team, which `team.admin` and `tenant.admin` hold; for the owner of a new team, at the
parent team or at the tenant for a root team; for an invitation, its creator needs it when the invitation is accepted.

```ts
await runInTenant('acme', () => teams.addTeamMember(teamAdmin, teamId, { type: 'user', id: 'newcomer' }));
// newcomer now holds tenant.member at tenant:acme and team.member at the team
```

- To let only tenant admins bring people in, remove the grant from `team.admin` in your configuration:
  `{ authz: { rbac: { roles: { 'team.admin': { revoke: ['team:members.admit'] } } } } }`.
- Leaving a team never removes the tenant membership.
- A group or a team added as a member (a set) brings nobody new into the tenant.
- Someone who is in no tenant yet accepts an invitation with its token alone: the entry finds the invitation by the
  token's hash across tenants, as `SYSTEM`, and runs the acceptance inside the invitation's tenant when that tenant is
  active; the invitation of a suspended or deleting tenant answers `invitation_unknown`. Over HTTP the accept route
  needs no tenant (`import '@spinajs/teams-http/tenancy'`). Inside a tenant scope only that tenant's invitations are
  found. On PostgreSQL with row level security on the team tables, the lookup across tenants reads no row unless the
  process connects as `tenancy.orm.rlsBypassRole`: every acceptance outside a tenant then answers `invitation_unknown`.
- A grant written straight through `AuthzAdmin` inside a tenant scope, at a team or a group, to a principal that holds no
  tenant role is refused with `hook:not_a_tenant_member`, unless the same batch grants it a tenant role. Grant
  `tenant.member` first, or go through `@spinajs/teams`. A dry run is not judged (`@spinajs/teams` dry-runs a join
  before the batch that adds `tenant.member`): the dry run of such a grant answers ok, and the real call is refused.
- A tenant role is a role of the `tenant` ladder this package declares: `tenant.member`, `tenant.admin` and
  `tenant.owner`. A role an app adds to that ladder does not count; its holder is treated as no member, which fails
  closed (a team join asks `team:members.admit` and adds `tenant.member`, a raw grant is refused).

## Leaving a tenant

```ts
import { removeTenantMember } from '@spinajs/tenancy-orm/teams';

const removed = await runInTenant('acme', () => removeTenantMember(tenantAdmin, { type: 'user', id: 'u7' }));
// removed.scopes: ['tenant:acme', 'team:…', 'group:…']; removed.sets: the group sets u7 was added to
```

The actor needs `tenant:members.remove` at the tenant. Everything u7 holds at the tenant and at its teams and groups is
revoked; what u7 holds in other tenants stays.

- An owner of a team is refused with `conflict`: transfer the ownership of the team first, or, for a team in its
  deletion grace, restore or purge it first. Nothing is revoked then.
- u7's tenant roles go first, in a batch run as the actor, so the admin guard judges it in AuthzAdmin's serialized
  transaction: a `tenant.admin` cannot remove a `tenant.owner` (`escalation`), and the last `tenant.owner` stays
  (`last_holder`), also when two owners remove each other at once. Nothing is revoked when it refuses.
- The roles at the tenant's teams and groups follow as SYSTEM, in batches of `authz.admin.maxBatch` commands (100 by
  default). If one fails, u7 holds no tenant role of its own any more; a tenant role it reaches through a group or a
  team of the tenant stays until `removeTenantMember` is called again, which finishes the rest.
- A `team.owner` u7 is given during the call is not revoked, so that team keeps its owner. Another team role given
  during the call also stays; without a tenant role it grants nothing, and it counts again once u7 is admitted to the
  tenant again.

## Deleting a tenant

`purgeTenantTeams()`, run inside the tenant's scope, purges every team of the tenant with its sub-teams, groups,
invitations and authz scopes. It is for the deletion of the tenant and checks no permission and no tenant state: call it
only for a tenant that is being deleted.

The entry registers `TenantTeamsPart`, the data part `teams` of a tenant's deletion, which calls it only for a tenant
that is `deleting`, inside its scope ([Export and deletion](08-export-and-delete.md#the-bridges)).
