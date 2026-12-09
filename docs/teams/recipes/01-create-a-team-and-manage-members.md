# Create a team and manage its members

Let a user create a team, add colleagues, promote one to admin and hand the team over to a new owner. `TeamService` checks every call against the actor's roles, so an admin cannot make someone owner and nobody can remove the last owner.

## When to use

- Your app has workspaces, organisations or teams that users create themselves.
- Team admins manage the member list from your own UI or API.
- Ownership must survive people leaving: the team always keeps one `team.owner`.

## What you need

- Packages: `@spinajs/teams`, `@spinajs/authz`, `@spinajs/authz-rbac`, `@spinajs/authz-orm`, `@spinajs/di`
- The setup of the [package README](../README.md): the teams migrations, `DbAssignmentStore` and `DbAuthzAdminBackend`.
- A role that grants `team:create` at `$global` to the users who may create root teams.

## Steps

1. Give users the right to create root teams. A root team is checked against `team:create` at `$global` (the `TeamRootScope` default). Define an app role that may sit at `$global` and grants it, then assign that role the way your app assigns roles (for example `authz.rbac.defaultRoles` of `@spinajs/users` for every new user).

```ts sample
const config = {
  authz: {
    rbac: {
      roles: {
        'app.teamCreator': { scopeTypes: ['$global'], grants: ['team:create'] },
      },
    },
  },
};

export default config;
```

2. Create the team. The creator becomes its `team.owner`; pass `owner` to name someone else.
3. Add members. `addTeamMember` grants `team.member` unless you pass another role.
4. Change a role with `setTeamRole`: it replaces every role the subject holds at the team.
5. List members with `members`, one page at a time.
6. Hand the team over with `transferOwnership`. The previous owner keeps `team.admin` unless you say otherwise.

```ts sample
import type { Principal } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { TEAM_ADMIN_ROLE, TeamService, subjectLabel } from '@spinajs/teams';
import type { TeamView } from '@spinajs/teams';

async function teams(): Promise<TeamService> {
  return (await DI.resolve(TeamService)) as TeamService;
}

/** The founder becomes the owner. */
export async function startTeam(founder: Principal, name: string): Promise<TeamView> {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return (await teams()).createTeam(founder, { slug, name, description: 'Created from the dashboard' });
}

export async function addColleague(admin: Principal, teamId: string, userId: string): Promise<void> {
  await (await teams()).addTeamMember(admin, teamId, { type: 'user', id: userId });
}

export async function makeAdmin(owner: Principal, teamId: string, userId: string): Promise<void> {
  await (await teams()).setTeamRole(owner, teamId, { type: 'user', id: userId }, TEAM_ADMIN_ROLE);
}

/** Lines like `user:42 team.admin`; a whole group shows as `group:<id>`. */
export async function roster(actor: Principal, teamId: string): Promise<string[]> {
  const page = await (await teams()).members(actor, teamId, { limit: 50, offset: 0 });
  return page.items.map((m) => `${subjectLabel(m.subject)} ${m.role}`);
}

export async function leaveToSuccessor(owner: Principal, teamId: string, successorId: string): Promise<void> {
  // keepAs: null leaves the previous owner nothing at the team.
  await (await teams()).transferOwnership(owner, teamId, { type: 'user', id: successorId }, { keepAs: null });
}

export async function removeColleague(admin: Principal, teamId: string, userId: string): Promise<void> {
  await (await teams()).removeTeamMember(admin, teamId, { type: 'user', id: userId });
}
```

7. Turn refusals into answers. A missing permission throws `AccessDenied`; a write the admin guard refuses throws `AuthzAdminFailure` with a stable `code`.

```ts sample
import { AccessDenied, AuthzAdminFailure } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { TeamService } from '@spinajs/teams';

/** Removes a member and says why it was refused, for the UI. */
export async function tryRemove(admin: Principal, teamId: string, userId: string): Promise<string> {
  const teams = (await DI.resolve(TeamService)) as TeamService;
  try {
    await teams.removeTeamMember(admin, teamId, { type: 'user', id: userId });
    return 'removed';
  } catch (e) {
    if (e instanceof AccessDenied) return 'You cannot manage members of this team.';
    if (e instanceof AuthzAdminFailure && e.code === 'last_holder') return 'The team needs an owner: transfer ownership first.';
    if (e instanceof AuthzAdminFailure && e.code === 'escalation') return 'You cannot change a member who ranks above you.';
    throw e;
  }
}
```

## How it works

- A team is a `Team` row and an authz scope `team:<id>`. Membership is an `authz_assignment` row: `user:42` holds `team.member` at `team:7`.
- The roles come with the package config: `team.member` < `team.admin` < `team.owner` on the ladder `team`. A member reads the team, an admin manages members, roles, invitations and groups, an owner may also archive, delete, transfer and create sub-teams.
- Every method first asserts a permission as the actor (`team:members.manage` for `addTeamMember`, `team:roles.manage` for `setTeamRole`). People-facing writes then go through `AuthzAdmin` as the actor, so the admin guard refuses escalation and removal of the last owner (`keepHolders` on `team.owner`).
- `createTeam` writes the owner assignment first, as `SYSTEM`, then inserts the row; a failed insert is undone by a second batch.

The full service contract is in the [package README](../README.md); the guard codes are in [the admin guard](../../authz-rbac/09-admin-guard.md).

## Variations

- **Over HTTP.** [`@spinajs/teams-http`](../../teams-http/README.md) exposes these calls as `POST /teams`, `POST /teams/:team/members`, `PATCH /teams/:team/members/:subject`, `POST /teams/:team/transfer` and more, each guarded by `@Access`.
- **Create a team for someone else.** A background job runs as `SYSTEM` and must name the owner: `createTeam(SYSTEM, { slug, name, owner: { type: 'user', id } })`.
- **Rename or re-slug.** `updateTeam(actor, id, { name, slug, description })` needs `team:update`; a taken slug throws `ResourceDuplicated`.
- **The user's own teams.** `teamsOf({ type: 'user', id })` returns every team and group the user belongs to with the roles held there; see [Build teams from groups and sub-teams](02-groups-and-sub-teams.md).

## Pitfalls

- **Slugs are global and checked strictly**: 1 to 64 lowercase letters, digits or inner dashes, unique across every team, deleted ones included until they are purged.
- **`setTeamRole` replaces, it does not add.** The subject keeps only the new role at the team.
- **`SYSTEM` cannot transfer ownership** (`InvalidArgument`): it owns nothing. Use `setTeamRole` as `SYSTEM` instead.
- **App permissions on team roles must list type `team`.** Otherwise every grant of that role by a user fails with `escalation`; see [Put your own resources under a team](03-team-owned-resources.md).

## See also

- [`@spinajs/teams`](../README.md)
- [Assigning roles](../../authz-rbac/04-assigning-roles.md)
- [AuthzAdmin](../../authz/10-authz-admin.md)
- [Invite people by link or email](04-invite-people.md)
