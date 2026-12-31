# Build teams from groups and sub-teams

Split a team into groups (Backend, Frontend, an on-call rota) and nest teams inside teams (a department with its squads). Membership flows upward: a user in a nested group is a member of every outer group and of the team, and a sub-team's members are members of its parent. One role granted to a group or a team reaches all its members.

## When to use

- A team has internal units that need their own member lists or their own access.
- Your organisation is a tree: company, department, squad.
- You want to give a role to "everyone in QA" once, not user by user.
- A page shows "my teams" or "people I work with".

## What you need

- Packages: `@spinajs/teams`, `@spinajs/authz`, `@spinajs/di`
- A team and an actor who is its admin or owner ([Create a team and manage its members](01-create-a-team-and-manage-members.md)).
- `DbAssignmentStore` with its `DbMembershipStore` closure store: `teamsOf` and `teammatesOf` throw `InvalidOperation` without both.

## Steps

1. Create groups inside the team. Pass `parentId` to nest one group in another of the same team.
2. Add members to a group. A subject is a principal `{ type, id }`, a whole group `{ group: id }` or a whole team `{ team: id }`.
3. Create a sub-team with `parentId`. The creator needs `team:create` at the parent, which `team.owner` grants.
4. Grant a role to a whole group: every member, present and future, holds it.
5. Read the result from the user's side with `teamsOf` and `teammatesOf`.

```ts sample
import type { Principal } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { GroupService, TEAM_ADMIN_ROLE, TeamService } from '@spinajs/teams';

async function services() {
  const teams = (await DI.resolve(TeamService)) as TeamService;
  const groups = (await DI.resolve(GroupService)) as GroupService;
  return { teams, groups };
}

/** Engineering > Backend > On-call, plus a Platform squad below the Engineering team. */
export async function buildEngineering(owner: Principal, engineeringId: string, aliceId: string, bobId: string) {
  const { teams, groups } = await services();

  const backend = await groups.createGroup(owner, engineeringId, { slug: 'backend', name: 'Backend' });
  const onCall = await groups.createGroup(owner, engineeringId, { slug: 'on-call', name: 'On-call', parentId: backend.id });

  // Alice is now a member of On-call, Backend and Engineering.
  await groups.addGroupMember(owner, onCall.id, { type: 'user', id: aliceId });
  await groups.addGroupMember(owner, backend.id, { type: 'user', id: bobId });

  // Members of Platform count as members of Engineering (teams.membership.subTeamsInParent).
  const platform = await teams.createTeam(owner, { slug: 'platform', name: 'Platform', parentId: engineeringId });

  // Everyone in On-call may manage Engineering's members, without a grant per person.
  await teams.grant(owner, { group: onCall.id }, TEAM_ADMIN_ROLE, { type: 'team', id: engineeringId });

  return { backend, onCall, platform };
}
```

```ts sample
import { DI } from '@spinajs/di';
import { TEAM_ADMIN_ROLE, TeamService } from '@spinajs/teams';

/** The sidebar of the signed-in user: every team and group, with the roles held there. */
export async function sidebar(userId: string) {
  const teams = (await DI.resolve(TeamService)) as TeamService;
  const mine = await teams.teamsOf({ type: 'user', id: userId });
  return {
    teams: mine.teams.map((t) => ({ id: t.id, name: t.name, admin: t.roles.includes(TEAM_ADMIN_ROLE), archived: t.archivedAt !== null })),
    groups: mine.groups.map((g) => ({ id: g.id, teamId: g.teamId, name: g.name })),
  };
}

/** The other admins of each of the user's teams, e.g. to ask for access. */
export async function adminsToAsk(userId: string) {
  const teams = (await DI.resolve(TeamService)) as TeamService;
  const perTeam = await teams.teammatesOf({ type: 'user', id: userId }, { roles: [TEAM_ADMIN_ROLE, 'team.owner'] });
  return perTeam.map(({ teamId, members }) => ({ teamId, admins: members.map((m) => m.subject.id) }));
}
```

## How it works

```mermaid
flowchart BT
  Alice[user alice] -->|group.member| OnCall[group On-call]
  OnCall -->|group.member| Backend[group Backend]
  Backend -->|team.member| Eng[team Engineering]
  Platform[team Platform] -->|team.member| Eng
```

- Every group and team is a member set: `group:<id>#group.member` and `team:<id>#team.member`. Creating a group links its set into the set above it: a nested group into its outer group, a top-level group into its team. A sub-team's set is linked into its parent team's set when `teams.membership.subTeamsInParent` is `true` (the default, read when the link is written).
- The links are `authz_assignment` rows written by `AuthzAdmin` as `SYSTEM`; `DbMembershipStore` keeps their closure, so a check follows nested sets in one read (up to `authz.rbac.maxSetDepth` levels, default 8).
- Scopes form a second tree through the `@Parent` columns of `Team` and `Group`: a role at a team covers its groups, sub-teams and every resource below them.
- `teamsOf` reads the closure and the assignments once and returns teams and groups with the roles held at each, directly or through a set. `teammatesOf` expands each holding set to its members. Both read the principal's own data and check nothing.

## Variations

- **Move a group.** `moveGroup(actor, id, { parentId: null })` makes it top-level; below another group it needs `group:members.manage` there too, because its members join that group. Pass `teamId` to move it, with its sub-groups, into another team (needs `group:create` there).
- **Move a team.** `moveTeam(actor, id, parentId)` re-hangs a team and everything below it; `null` makes it a root team.
- **A group manager.** The shipped role `group.manager` may rename the group, manage its members and move it below another group it manages or to the top level of the team, and nothing else: `teams.grant(owner, { type: 'user', id }, 'group.manager', { type: 'group', id: groupId })`.
- **A whole team as a member.** `addGroupMember(actor, groupId, { team: otherTeamId })` puts every member of another team into the group.
- **List.** `listGroups(actor, teamId, page)` and `groups.members(actor, groupId, page)` return `{ items, total }`; the list holds only groups the actor may `group:read`.

## Pitfalls

- **Structural links cannot be removed as members.** Removing a top-level group from its team, or a sub-team from its parent, throws `InvalidArgument`; move or delete the group or sub-team instead.
- **A parent that holds a role needs more than a structure permission.** Nesting a group or team below a set that holds a role, such as On-call above, is refused (`escalation` or `forbidden`) unless the actor could add a person there; see [Nesting and the roles of the parent](../README.md#nesting-and-the-roles-of-the-parent).
- **Slugs of groups are unique per team.** Moving a group to another team checks every slug of the moved subtree there (`ResourceDuplicated`).
- **Delete bottom-up.** `deleteGroup` refuses a group that still has sub-groups, and `deleteTeam` a team with live sub-teams.
- **`teamsOf` is not an access check.** It reports membership even when a principal's ceiling denies it the team; use it for navigation, and check access with the services.

## See also

- [`@spinajs/teams`](../README.md)
- [Teams, groups and other subject sets](../../authz-rbac/04-assigning-roles.md#teams-groups-and-other-subject-sets)
- [The ancestor table](../../authz-orm/06-ancestor-table.md)
- [Put your own resources under a team](03-team-owned-resources.md)
