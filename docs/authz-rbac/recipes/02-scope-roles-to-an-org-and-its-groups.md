# Scope roles to an org and grant them to groups

Hold every role at one place in the resource tree (`org.admin` at `org:acme`, `project.editor` at `project:42`), and grant roles to a whole group of people at once through a subject set. With `authz.rbac.setsWithin`, a group of one org can never be granted access in another org.

## When to use

- A multi-org (multi-tenant) app: an admin of one org must not reach another org.
- Departments, squads or classes need access to projects as a group, and membership changes often.
- You do not use `@spinajs/teams`, or you need a grouping it does not model. With teams installed, start from [Build teams from groups and sub-teams](../../teams/recipes/02-groups-and-sub-teams.md); it is built on the same sets.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-rbac`, `@spinajs/authz-orm`, `@spinajs/orm`
- The RBAC tables migrated ([Keep role assignments in the database](03-keep-assignments-in-the-database.md)), with `DbMembershipStore`, the default next to `DbAssignmentStore`.
- A signed-in org admin as the actor of the admin calls.

## Steps

1. Put departments and projects under their org, so a role at `org:acme` reaches them and authz knows which org a department set lies in.

```ts sample
import { AccessResource, Parent } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('org')
@Model('orgs')
export class Org extends ModelBase<Org> {
  @Primary()
  public id!: string;

  public name!: string;
}

@AccessResource('department')
@Model('departments')
export class Department extends ModelBase<Department> {
  @Primary()
  public id!: string;

  @Parent('org')
  public org_id!: string;

  public name!: string;
}

@AccessResource('project')
@Model('projects')
export class Project extends ModelBase<Project> {
  @Primary()
  public id!: string;

  @Parent('org')
  public org_id!: string;

  public name!: string;
}
```

2. Define the roles. `scopeTypes` says where each role may be held; `subjectSet: true` makes the holders of a role a group that can itself be granted roles. Keep sets inside their org with `setsWithin`.

```ts sample
const config = {
  authz: {
    models: ['RbacModel'],
    permissions: {
      'project:read': { types: ['project', 'org'], list: true },
      'project:edit': { types: ['project', 'org'] },
      'authz:assignments.manage': { types: ['org', 'department', 'project'] },
    },
    rbac: {
      setsWithin: ['org'],
      roles: {
        'org.member': { subjectSet: true, scopeTypes: ['org'], grants: ['project:read'] },
        'org.admin': { scopeTypes: ['org'], extends: ['org.member'], grants: ['project:edit', 'authz:assignments.manage'] },
        'department.member': { subjectSet: true, scopeTypes: ['department'] },
        'project.editor': { scopeTypes: ['project'], grants: ['project:read', 'project:edit'] },
      },
    },
  },
};

export default config;
```

3. Manage the group and its grants through `AuthzAdmin`. `set.addMember` assigns the set's role to a person; granting a role to the set gives it to every member, now and later.

```ts sample
import { AuthzAdminFailure, authz } from '@spinajs/authz';
import type { AuthzCommand } from '@spinajs/authz';
import '@spinajs/authz-rbac';

const department = (id: string) => ({ role: 'department.member', scope: { type: 'department', id } });
const project = (id: string) => ({ type: 'project', id });

async function run(commands: AuthzCommand[], reason: string): Promise<void> {
  const results = await authz().admin().execute(authz().current(), commands, { reason });
  for (const r of results) {
    if (!r.ok) throw new AuthzAdminFailure(r.error.code, r.error.message, r.error.field);
  }
}

export async function addToDepartment(userId: string, departmentId: string): Promise<void> {
  await run([{ kind: 'set.addMember', set: department(departmentId), member: { type: 'user', id: userId } }], 'department: add member');
}

export async function removeFromDepartment(userId: string, departmentId: string): Promise<void> {
  await run([{ kind: 'set.removeMember', set: department(departmentId), member: { type: 'user', id: userId } }], 'department: remove member');
}

export async function shareProjectWithDepartment(departmentId: string, projectId: string): Promise<void> {
  await run([{ kind: 'assignment.grant', subject: { set: department(departmentId) }, role: 'project.editor', scope: project(projectId) }], 'project: share with department');
}

export async function unshareProject(departmentId: string, projectId: string): Promise<void> {
  await run([{ kind: 'assignment.revokeWhere', scope: project(projectId), subject: { set: department(departmentId) }, role: 'project.editor' }], 'project: unshare');
}

export async function canEditProject(projectId: string): Promise<boolean> {
  return authz().can(authz().current(), 'project:edit', project(projectId));
}
```

4. Make the first admin of each org with `assign` at the org (see [Seed the roles new users, orgs and operators start with](04-seed-roles-for-users-orgs-and-operators.md)). An `org.admin` then manages departments and projects of that org only: their `authz:assignments.manage` holds at `org:acme` and below.

## How it works

```mermaid
flowchart BT
  P[project 42] -->|"@Parent('org')"| O[org acme]
  D[department sales] -->|"@Parent('org')"| O
  Ann[user ann] -.->|department.member at| D
  S[members of department sales] -.->|project.editor at| P
  Ann -.->|member of| S
```

- An assignment at a scope applies to that resource and every resource below it. `org.admin` at `org:acme` reaches `project:42`; it reaches nothing in `org:globex`.
- `set.addMember` writes an assignment of `department.member` at `department:sales`. `DbMembershipStore` keeps `authz_subject_membership`, the closure of who belongs to which set, in the same transaction, so a check reads Ann's memberships with one indexed read.
- At check time `RbacSubjectResolver` adds the sets Ann belongs to as subjects, so the `project.editor` row granted to the set counts for her. Removing her from the department ends that access everywhere, with no per-project clean-up.
- `org.admin` extends `org.member`, so every org admin is a member of the org set too.
- `setsWithin: ['org']`: the department set lies under `org:acme`, so it can be granted roles only at `org:acme` or below. A grant at a project of another org, or at `$global`, fails with `forbidden` on `subject.set.scope`, for every actor including `SYSTEM`.
- Every write passes the [admin guard](../09-admin-guard.md): an org admin may grant `project.editor` because they hold each of its permissions at the project.

Full rules: [Assigning roles: subject sets](../04-assigning-roles.md#teams-groups-and-other-subject-sets).

## Variations

- **Org-wide groups.** Grant a role to `{ set: { role: 'org.member', scope: { type: 'org', id: 'acme' } } }` to give it to every member of the org.
- **Nested groups.** Grant `department.member` at `department:sales` to the set of `department:emea-sales`: its members become members of sales too. `authz.rbac.maxSetDepth` (default `8`) limits the nesting; a cycle fails with `set_cycle`.
- **Temporary members.** `set.addMember` takes `expiresAt`; the membership, and every grant it carries, ends then.
- **Tenants from `@spinajs/tenancy-orm`.** It sets `setsWithin: ['tenant']` for you ([Authorization in tenancy-orm](../../tenancy-orm/10-authz.md)).
- **Lists.** `Project.query().accessible('project:read')` from authz-orm filters by the same assignments and set memberships ([Access lists](../../authz-orm/01-access-lists.md)).

## Pitfalls

- **A set role needs `subjectSet: true`.** Granting to a set of any other role fails with `unknown_role`.
- **Without a membership store sets are one level deep.** Only a principal's own assignments make it a member; nested sets need `DbMembershipStore` (or another `MembershipStore`).
- **`setsWithin` needs the parent link.** A department model without `@Parent('org')` lies under no org, so its set may be granted anywhere. With the column declared, a department whose ancestor row is missing is refused with `forbidden`, naming the missing link.
- **Grants made before `setsWithin` was set stay.** The key checks new grants only; review the assignments whose subject is a set and revoke those outside their org.
- **`assignment.revokeWhere` with a set subject removes the set's grants, not its members.** Use `set.removeMember` to take a person out.

## See also

- [Assigning roles](../04-assigning-roles.md)
- [Admin guard](../09-admin-guard.md)
- [Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md) in the authz recipes
- [Design a role hierarchy](01-design-a-role-hierarchy.md)
