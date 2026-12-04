# Put your own resources under a team

Make your app's records (projects, documents, boards) belong to a team, so team roles decide who reads and edits them. Add a `@Parent('team')` column to the model and permissions to the team roles; you write no membership checks of your own.

## When to use

- Every record of a kind belongs to exactly one team, and team members should see it.
- Team admins should edit what members only read.
- An archived team should freeze its records too.

## What you need

- Packages: `@spinajs/teams`, `@spinajs/authz`, `@spinajs/authz-orm`, `@spinajs/orm`
- A migration for your table with a `team_id` column, on the connection authz-orm reads ([The `authz` connection and records](../../authz-orm/03-authz-connection-and-records.md)).
- `@spinajs/authz-abac` for the archive freeze.

## Steps

1. Declare the model an access resource whose parent is a team.

```ts sample
import { AccessResource, Parent } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('project')
@Model('projects')
export class Project extends ModelBase<Project> {
  @Primary()
  public id!: string;

  @Parent('team')
  public team_id!: string;

  public name!: string;
}
```

2. Declare the permissions and add them to the team roles. Each permission lists `team` in its `types` next to `project`, and `project:read` is `list: true` so lists can filter by it. Role grants in your config are added to the grants the teams config ships.
3. Freeze projects of archived teams with the same ABAC condition the teams config uses for groups. Creating is checked at the team, where the shipped policy `teams.archived.write` already denies it.

```ts sample
const config = {
  authz: {
    permissions: {
      'project:read': { types: ['project', 'team'], list: true },
      'project:create': { types: ['project', 'team'] },
      'project:update': { types: ['project', 'team'] },
      'project:delete': { types: ['project', 'team'] },
    },
    rbac: {
      roles: {
        'team.member': { grants: ['project:read', 'project:create'] },
        'team.admin': { grants: ['project:update', 'project:delete'] },
      },
    },
    abac: {
      policies: [
        {
          id: 'app.projects.archived',
          effect: 'deny',
          permissions: ['project:update', 'project:delete'],
          resourceTypes: ['project'],
          when: { attr: 'scope.team.archived', eq: true },
          reason: 'team_archived',
        },
      ],
    },
  },
};

export default config;
```

4. Check single records and filter lists through authz. A member now reads every project of the team, and of its sub-teams.

```ts sample
import { randomUUID } from 'node:crypto';

import { authz } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { AccessResource, Parent } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('project')
@Model('projects')
export class Project extends ModelBase<Project> {
  @Primary()
  public id!: string;

  @Parent('team')
  public team_id!: string;

  public name!: string;
}

export async function teamProjects(teamId: string): Promise<Project[]> {
  return await Project.query().within({ type: 'team', id: teamId }).accessible('project:read');
}

export async function createProject(actor: Principal, teamId: string, name: string): Promise<Project> {
  // A new row has no id yet: check at the team it will hang under.
  await authz().assert(actor, 'project:create', { type: 'team', id: teamId });
  const project = new Project({ id: randomUUID(), team_id: teamId, name });
  await project.insert();
  return project;
}

export async function renameProject(actor: Principal, id: string, name: string): Promise<void> {
  const project = await Project.getOrFail(id);
  await authz().assert(actor, 'project:update', project);
  await project.update({ name });
}
```

## How it works

```mermaid
flowchart BT
  P[project p1] -->|"@Parent('team')"| T[team Platform]
  T -->|parent_id| E[team Engineering]
  Alice[user alice] -.->|team.member at| E
```

- `@Parent('team')` puts each project row under its team in the authz-orm ancestor table. A role held at a team covers everything below it: its groups, sub-teams and your projects.
- The team ladder (`team.member` < `team.admin` < `team.owner`) has no `resourceTypes`, so its grants apply to every type below a team, yours included.
- The admin guard checks each permission of a granted team role at the team. A permission whose `types` leave out `team` counts as not held there, so adding a member would fail with `escalation`, even for the owner. That is why every permission lists `team`.
- `.accessible('project:read')` turns the current principal's roles into a SQL filter: the request's principal, or the one `runWithPrincipal(principal, fn)` sets. `.within()` narrows it to one team's subtree.
- `archiveTeam` sets the scope attribute `archived` on the team; the policy reads it as `scope.team.archived` on every project below.

Details: [Declaring access resources](../../authz-orm/04-access-resources.md), [Access lists](../../authz-orm/01-access-lists.md), [ABAC policies](../../authz-abac/02-policies.md).

## Variations

- **Under a group.** `@Parent('group')` puts a record under a group; group roles at that group then reach it, and team roles still reach it through the group's team. Permissions granted by group roles list `group` in their `types`.
- **Share with another team.** Grant a whole team a role on one record: `teams.grant(actor, { team: partnerTeamId }, 'project.viewer', { type: 'project', id })`, where `project.viewer` is a role your app defines. At a scope that is not a team or group, `AuthzAdmin`'s permission for that scope type decides (`authz.admin.permissions`, default `authz:assignments.manage`); see [Give a team edit rights on a project](../../authz-rbac/04-assigning-roles.md#give-a-team-edit-rights-on-a-project).

## Pitfalls

- **Leaving `team` out of a permission's `types`** makes every grant of the team role by a user fail with `escalation`, and the message names the role, not the permission.
- **Do not mark `project:update` or `project:delete` `list: true`** while the archive policy covers them: ABAC cannot plan `scope.*` policies, so `.accessible()` and `.withAccess()` cannot use them.
- **A list without `.accessible()`** is flagged by the authz-orm runtime guard (an error in tests); see [The runtime guard](../../authz-orm/07-runtime-guard.md).
- **Purging a team does not delete your rows.** Remove them when the team is purged; see [Archive, delete and purge teams](05-archive-delete-purge.md).

## See also

- [`@spinajs/teams`](../README.md)
- [Roles and permissions](../../authz-rbac/03-roles-and-permissions.md)
- [Build teams from groups and sub-teams](02-groups-and-sub-teams.md)
