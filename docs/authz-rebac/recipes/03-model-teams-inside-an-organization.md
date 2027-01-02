# Model teams inside an organization

Teams contain people and other teams, belong to an organization, and are managed by their leads and by the organization's admins. Projects are shared with teams, so joining a team gives access to its projects and leaving it takes that access away. One person can be blocked from a project whatever their teams grant.

## When to use

- Access follows membership: a new hire added to a team must see that team's projects at once.
- Teams nest (`backend` is part of `platform`), and a grant to the outer team covers the inner one.
- People who manage a team (its lead, the organization's admins) add and remove its members themselves.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-rebac`
- The model registered and the admin set up as in [Share documents with people and groups](01-share-documents-with-people-and-groups.md).

## Steps

1. Describe the three namespaces. `team#member` admits `team#member`, which is what makes teams nest. `manage` uses an arrow to the team's organization, so an org admin manages every team of the org. `read` on a project subtracts `blocked` from everyone the shares reach.

```ts
// config/authz.ts
export default {
  authz: {
    models: ['AppRebacModel'],
    permissions: { 'team:manage': {}, 'project:read': {}, 'project:share': {} },
    admin: {
      permissions: { 'tuple.*': { team: 'team:manage', project: 'project:share' } },
    },
    rebac: {
      permissions: { 'team:manage': 'team#manage', 'project:read': 'project#read', 'project:share': 'project#share' },
      namespaces: {
        org: { relations: { admin: ['user'], member: ['user', 'team#member'] } },
        team: {
          relations: { org: ['org'], lead: ['user'], member: ['user', 'team#member'] },
          permissions: { manage: { union: ['lead', 'org->admin'] } },
        },
        project: {
          relations: { org: ['org'], viewer: ['user', 'team#member', 'org#member'], blocked: ['user'] },
          permissions: {
            share: 'org->admin',
            read: { exclusion: { base: { union: ['viewer', 'org->admin'] }, subtract: 'blocked' } },
          },
        },
      },
    },
  },
};
```

2. Manage teams with tuple commands. With the mapping in `authz.admin.permissions`, a command on `team:<id>` needs `team:manage` there, so a team lead may change their own team and nobody else's.

```ts sample
import { AuthzAdminFailure, authz } from '@spinajs/authz';
import type { AuthzCommand } from '@spinajs/authz';
import type { Tuple } from '@spinajs/authz-rebac';
import '@spinajs/authz-rebac';

const team = (id: string) => ({ type: 'team', id });
const membersOf = (teamId: string) => ({ object: team(teamId), relation: 'member' });

async function run(commands: AuthzCommand[], reason: string): Promise<void> {
  const results = await authz().admin().execute(authz().current(), commands, { reason });
  for (const r of results) {
    if (!r.ok) throw new AuthzAdminFailure(r.error.code, r.error.message, r.error.field);
  }
}

export async function addMember(teamId: string, userId: string): Promise<void> {
  const tuple: Tuple = { object: team(teamId), relation: 'member', subject: { type: 'user', id: userId } };
  await run([{ kind: 'tuple.write', tuple }], 'team member added');
}

export async function removeMember(teamId: string, userId: string): Promise<void> {
  const tuple: Tuple = { object: team(teamId), relation: 'member', subject: { type: 'user', id: userId } };
  await run([{ kind: 'tuple.delete', tuple }], 'team member removed');
}

// Every member of `childId` becomes a member of `parentId`; the caller must manage the parent team.
export async function nestTeam(parentId: string, childId: string): Promise<void> {
  await run([{ kind: 'tuple.write', tuple: { object: team(parentId), relation: 'member', subject: membersOf(childId) } }], 'team nested');
}

export async function shareProjectWithTeam(projectId: string, teamId: string): Promise<void> {
  await run([{ kind: 'tuple.write', tuple: { object: { type: 'project', id: projectId }, relation: 'viewer', subject: membersOf(teamId) } }], 'project shared');
}

export async function blockOnProject(projectId: string, userId: string): Promise<void> {
  await run([{ kind: 'tuple.write', tuple: { object: { type: 'project', id: projectId }, relation: 'blocked', subject: { type: 'user', id: userId } } }], 'user blocked');
}
```

3. Check what the graph gives. The test builds one organization and asks the questions your app will ask.

```ts sample
import { fakeModelInitContext, userPrincipal } from '@spinajs/authz-testing';
import { MemoryTupleStore, RebacModel } from '@spinajs/authz-rebac';
import type { Membership, Tuple } from '@spinajs/authz-rebac';

const t = (type: string, id: string, relation: string, subject: Tuple['subject']): Tuple => ({ object: { type, id }, relation, subject });
const user = (id: string) => ({ type: 'user', id });
const members = (teamId: string) => ({ object: { type: 'team', id: teamId }, relation: 'member' });

export async function organization(): Promise<Record<string, Membership>> {
  const store = new MemoryTupleStore([
    t('org', 'acme', 'admin', user('dana')),
    t('team', 'platform', 'org', { type: 'org', id: 'acme' }),
    t('team', 'backend', 'org', { type: 'org', id: 'acme' }),
    t('team', 'backend', 'lead', user('lee')),
    t('team', 'platform', 'member', members('backend')),
    t('team', 'backend', 'member', user('bob')),
    t('team', 'backend', 'member', user('eve')),
    t('project', 'api', 'org', { type: 'org', id: 'acme' }),
    t('project', 'api', 'viewer', members('platform')),
    t('project', 'api', 'blocked', user('eve')),
  ]);
  const model = new RebacModel({
    store,
    permissions: { 'team:manage': 'team#manage', 'project:read': 'project#read' },
    namespaces: {
      org: { relations: { admin: ['user'], member: ['user', 'team#member'] } },
      team: { relations: { org: ['org'], lead: ['user'], member: ['user', 'team#member'] }, permissions: { manage: { union: ['lead', 'org->admin'] } } },
      project: {
        relations: { org: ['org'], viewer: ['user', 'team#member', 'org#member'], blocked: ['user'] },
        permissions: { read: { exclusion: { base: { union: ['viewer', 'org->admin'] }, subtract: 'blocked' } } },
      },
    },
  });
  await model.init(fakeModelInitContext({ model: 'rebac', permissions: [{ name: 'team:manage', types: ['team'] }, { name: 'project:read', types: ['project'] }] }));

  const api = { type: 'project', id: 'api' };
  return {
    'bob reads api': await model.check(api, 'read', userPrincipal('bob')), // member: backend is part of platform
    'eve reads api': await model.check(api, 'read', userPrincipal('eve')), // not: blocked
    'dana reads api': await model.check(api, 'read', userPrincipal('dana')), // member: org admin
    'lee manages backend': await model.check({ type: 'team', id: 'backend' }, 'manage', userPrincipal('lee')), // member
    'lee manages platform': await model.check({ type: 'team', id: 'platform' }, 'manage', userPrincipal('lee')), // not
    'dana manages platform': await model.check({ type: 'team', id: 'platform' }, 'manage', userPrincipal('dana')), // member
  };
}
```

## How it works

- **Nesting.** `team:platform#member@team:backend#member` is a subject set: to be a member of `platform`, the walk checks `member` on `backend`, one hop deeper. Each level of nesting is one hop against `authz.rebac.limit.maxDepth` (8).
- **Cycles.** If `backend` contains `platform` and `platform` contains `backend`, the second visit of a node on the current path answers "not a member": the loop grants nothing and raises no error.
- **The org arrow.** `manage: { union: ['lead', 'org->admin'] }` reads `team:backend#org`, finds `org:acme` and checks `admin` there.
- **Exclusion.** `read` is `member` when the base holds and `blocked` does not. If `blocked` cannot be decided (a limit cut the walk), the answer is not a grant.

Every rewrite is listed in [Namespaces](../02-namespaces.md#rewrites); how a check walks them, in [The ReBAC model](../01-rebac-model.md#a-check).

## Variations

- **Everyone in the org.** Share with `org:acme#member`, and admit `team#member` on `org#member` (as above) so members of the org's teams count, or write `org:acme#member@user:x` for people outside any team.
- **Two keys for a sensitive action.** `{ intersection: ['editor', 'approved'] }` grants only to those who hold both relations ([Namespaces](../02-namespaces.md#shape)).
- **Membership that ends.** Admit `'user with not_expired'` on `team#member` and give a contractor a tuple with `caveat: { name: 'not_expired', context: { 'env.until': '2027-03-31T00:00:00Z' } }` ([Conditional tuples](../06-conditional-tuples.md)).
- **Teams already in your user tables.** When roles on teams suit you better than tuples, `@spinajs/authz-rbac` grants roles to subject sets of its own ([Teams, groups and other subject sets](../../authz-rbac/04-assigning-roles.md#teams-groups-and-other-subject-sets)).

## Pitfalls

- **`blocked` only takes back what ReBAC gave.** The model never denies: if RBAC or another model also permits `project:read`, a blocked user is still allowed. Use a deny-capable model (an ABAC deny policy, an RBAC deny role) for a veto that wins over every grant ([Policies](../../authz-abac/02-policies.md)).
- **Exclusion has no SQL list plan.** A permission that reaches an exclusion cannot be `list: true`: the boot refuses it, and `.accessible()` is not available for it ([Lists](../04-lists.md#why-exclusion-is-not-planned)). Keep `project:read` off lists, or move `blocked` out of the permission you list.
- **A lead is not a member.** `lead` and `member` are separate relations; add `lead` to the union of the permissions that should cover leads, or write both tuples.
- **Deep nesting meets the limit.** A member whose only path to the project takes more than `maxDepth` hops is not proven, and the check fails with `model_error` instead of a plain denial. Raise `authz.rebac.limit.maxDepth` or flatten the hierarchy.

## See also

- [Share documents with people and groups](01-share-documents-with-people-and-groups.md)
- [See who has access to an object and why](05-see-who-has-access-and-why.md)
- [Tuple administration](../05-tuple-administration.md)
- [Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md) in authz
