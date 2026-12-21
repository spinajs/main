# `@spinajs/teams`

Teams, groups and invitations on authz-v3. Teams and groups are `@AccessResource` models, membership is `authz_assignment` rows, and every write goes through `AuthzAdmin`.

It ships no HTTP routes and no `VerifiedEmailSource`: the app provides both.

## Install

```sh
npm install @spinajs/teams
```

## Features

| Feature | What it does |
| --- | --- |
| [Invitations](01-invitations.md) | Link and email invitations into a team or group: create, revoke, resend, and accept once per user under a use limit. |
| [Teams and tenancy](#teams-and-tenancy) | With `@spinajs/tenancy` the app must set `teams.tenancy`; in this release only `false` boots, and teams stay global. |

## Recipes

Step-by-step guides for common tasks, from creating a team and inviting people to team-owned resources and purging teams: [teams recipes](recipes/README.md).

## Quick start

```ts sample
import type { Principal } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { InvitationService } from '@spinajs/teams';

/** Invites a colleague by email as a team member; the mail goes out at once. */
export async function inviteColleague(owner: Principal, teamId: string, email: string): Promise<void> {
  const invitations = (await DI.resolve(InvitationService)) as InvitationService;
  await invitations.create(owner, { teamId, role: 'team.member', email });
}
```

Email invitations need `teams.invitations.secret`, a registered `VerifiedEmailSource` and an email connection; see [Invitations](01-invitations.md#configuration).

## Creating a team or a group: the order of the writes

`createGroup` inserts the group's row first, then links the group's member set to its team (or to its outer group)
with one `AuthzAdmin` grant. `createTeam` grants the owner first (never a team without an owner), inserts the row,
then links a sub-team's member set to its parent (`teams.membership.subTeamsInParent`). The row comes before the link
because `authz.rbac.setsWithin` places a member set by the ancestors of its object, which only the inserted row has: a
set whose object authz does not know yet is refused. `AuthzAdmin` runs its own transaction and refuses to join a
caller's, so the insert and the link cannot commit together. What each failure leaves:

- The link is refused or throws: the new row is deleted again (for a team, the owner grant is revoked too), and the
  call fails with the link's error.
- The process dies between the insert and the link: a group (or sub-team) whose member set is not linked. This fails
  closed: its members do not become members of the team (or of the parent team); they gain nothing. Repair it with the
  link the create would have written, as `SYSTEM`:

  ```ts
  await authz.admin().execute(SYSTEM, [{ kind: 'assignment.grant', subject: { set: { role: 'group.member', scope: { type: 'group', id: groupId } } }, role: 'team.member', scope: { type: 'team', id: teamId } }], { reason: 'repair: link a group a crash left unlinked' });
  ```

  For a nested group the role is `group.member` at its outer group (`{ type: 'group', id: parentId }`); for a
  sub-team the subject is `{ set: { role: 'team.member', scope: { type: 'team', id: subTeamId } } }` and the role
  `team.member` at the parent team.
- The link fails and deleting the row fails too: the call fails with one error that names both failures; the row stays,
  unlinked, as after a crash, and is repaired the same way or deleted.

## Nesting and the roles of the parent

Members of a nested group or a sub-team also get the roles held by every set above it. The links are written as `SYSTEM`, so `createGroup`, `moveGroup`, `addGroupMember` with a group or team, `createTeam` with a `parentId` and `moveTeam` ask first, before anything is written:

1. Would the nested set newly reach a set that holds a live role: the parent's, or one above it? The team structure itself (a group in its team or outer group, a sub-team in its parent), deny roles, expired rows and sets it is already in do not count.
2. If not, the method needs only its own permissions. For `moveGroup` below another group these include `group:members.manage` at that group, as for `addGroupMember` there: a `group.manager` moves its group only below groups it manages too, or to the top level of the team.
3. If so, the actor must be able to add a member to the parent: `AuthzAdmin` dry-runs `set.addMember` there as the actor. It answers `AuthzAdminFailure` `escalation` for a role the actor does not cover, and `forbidden` when the actor may not add members there (`team:members.manage` at a team, `group:members.manage` at a group). `SYSTEM` is not asked.

The whole role counts, also a grant with a condition that is not met. A parent that holds a role with `requiresTag` on a permission the actor does not hold itself refuses structure work below it with `escalation`, even to the owner of the team and even when the tag is missing: adding a person there is refused for the same reason. Build the structure before granting such a role, or let somebody who holds the permission do it.

A role granted to the parent later is judged by that grant alone: whoever grants a role to a team or group gives it to everything nested in it.

Whoever holds `team:create` at a parent, or at `$global`, still joins the owner of a new sub-team to the parent as a `team.member`, with every permission the app adds to that role. Set `teams.membership.subTeamsInParent: false` to keep sub-teams out.

## Teams and tenancy

A root team (one without a parent) hangs at the scope the `TeamRootScope` port answers: `createTeam` checks
`team:create` there, and so does `moveTeam` for a team moved to the root. The default, `GlobalTeamRootScope`, answers
`$global`, so a role that grants `team:create` at `$global` creates root teams.

An app that imports `@spinajs/tenancy` must set `teams.tenancy`:

```json
{ "teams": { "tenancy": false } }
```

`false` keeps one global tree of teams: a team can hold users of several tenants, and a team id of one tenant is found
from another. Teams, groups and invitations are not confined to a tenant: `listTeams` lists the readable teams of every
tenant, and `getTeam` serves a team of another tenant to an actor the authz check allows. `false` is the only value
that boots with `@spinajs/tenancy` until `@spinajs/tenancy-orm/teams` ships in a later release; `true` then puts teams
inside tenants. In this release `true` refuses the boot.

`TeamsTenancyCheck`, an `AuthzContributor`, checks the key when the authz domain boots: it refuses `teams.tenancy` unset
(or empty, `null`) while tenancy is imported, and any value but `true` or `false`. An HTTP app boots that domain when
the server starts listening; a worker or a CLI without HTTP boots it at the first team operation the authz service
checks, so the refusal comes there, not at process start. `teamsOf` and `teammatesOf` read the role stores without
the authz service and never reach the check. Without `@spinajs/tenancy` the key may stay unset.

## Related packages

- [`@spinajs/authz`](../authz/README.md): `AuthzService` and `AuthzAdmin`, which check every call and write every membership.
- [`@spinajs/authz-rbac`](../authz-rbac/README.md): the team and group roles and the `DbAssignmentStore` membership needs.
- [`@spinajs/authz-orm`](../authz-orm/README.md): the ancestor table that puts groups and app resources under a team.
- [`@spinajs/authz-abac`](../authz-abac/README.md): the archived-team policies.
- [`@spinajs/email`](../email/README.md): sends invitation mails.
