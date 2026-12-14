# Design a role hierarchy

Build roles from small building blocks, rank the roles of one resource type on a ladder, let a scope-wide admin role hand out the top rank below it, and keep a deny role for blocking. Everything lives in `authz.rbac.roles` and `authz.rbac.ladders`; the boot refuses a hierarchy that does not compile.

## When to use

- Several job roles share the same permissions, and copying grants between them would drift.
- Roles of one resource are ranked (viewer < editor < maintainer), and a promotion should replace the lower role.
- Admins of an org must manage every project in it without an assignment per project.
- Someone must lose one permission while keeping the rest of their roles.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-rbac`
- `'RbacModel'` in `authz.models` ([Wiring the model](../README.md#wiring-the-model)).
- A resource tree that puts files under projects and projects under orgs, for example `@Parent` columns of [`@spinajs/authz-orm`](../../authz-orm/04-access-resources.md).

## Steps

1. Declare the permissions. List in `types` every resource type the permission is checked on, and every scope type a role granting it is assigned at: the admin guard checks a granted role's permissions at the scope of the grant.
2. Put shared grants in building-block roles with `assignable: false`, so nobody assigns them by mistake.
3. Rank the roles of one resource on a ladder, weakest first. Each ladder role holds the grants of every role below it.
4. Give the org admin role `implies`: holding it at an org makes its holder `project.maintainer` of the org and everything below it.
5. Add a deny role for the permission you need to take away from one person.

```ts sample
const config = {
  authz: {
    models: ['RbacModel'],
    permissions: {
      'org:manage': { types: ['org'] },
      'org:billing': { types: ['org'] },
      'project:read': { types: ['project', 'file', 'org'] },
      'project:settings': { types: ['project', 'org'] },
      'file:read': { types: ['file', 'project', 'org'] },
      'file:edit': { types: ['file', 'project', 'org'] },
      'file:delete': { types: ['file', 'project', 'org'], consistency: 'fresh' },
    },
    rbac: {
      ladders: {
        project: { roles: ['project.viewer', 'project.editor', 'project.maintainer'], resourceTypes: ['org', 'project', 'file'] },
      },
      roles: {
        'files.reader': { assignable: false, grants: ['file:read'] },
        'files.writer': { assignable: false, extends: ['files.reader'], grants: ['file:edit'] },

        'project.viewer': { ladder: 'project', scopeTypes: ['project', 'file'], extends: ['files.reader'], grants: ['project:read'] },
        'project.editor': { ladder: 'project', scopeTypes: ['project', 'file'], extends: ['files.writer'] },
        'project.maintainer': { ladder: 'project', scopeTypes: ['project'], grants: ['project:settings', 'file:delete'] },

        'org.admin': {
          scopeTypes: ['org'],
          grants: ['org:manage', 'org:billing'],
          implies: [{ role: 'project.maintainer', at: 'self-and-descendants' }],
        },

        'billing.blocked': { deny: true, scopeTypes: ['org'], grants: ['org:billing'] },
      },
    },
  },
};

export default config;
```

6. Check the hierarchy before a deploy. The command boots authz, compiles the roles and lists the effective grants of one role:

```sh
npx spinajs authz:check-config --explain-role project.maintainer
```

7. Pin the hierarchy in a test, so a later config change that widens a role fails the build. `RbacService.grantsOf(role)` returns the compiled grants of the role's closure, with the role that declares each one.

```ts sample
import { DI } from '@spinajs/di';
import { AuthzService } from '@spinajs/authz';
import { RbacService } from '@spinajs/authz-rbac';

/** Throws when `role` gives any of `forbidden`, naming the role in its closure that grants it. */
export async function assertRoleLacks(role: string, forbidden: readonly string[]): Promise<void> {
  await DI.resolve(AuthzService);
  const rbac = await DI.resolve(RbacService);
  const leaks = rbac.grantsOf(role).filter((g) => forbidden.includes(g.permission));
  if (leaks.length > 0) {
    throw new Error(`${role} grants ${leaks.map((g) => `${g.permission} (declared by ${g.role})`).join(', ')}`);
  }
}

// await assertRoleLacks('project.editor', ['file:delete', 'project:settings']);
```

## How it works

```mermaid
flowchart BT
  R[files.reader] --> W[files.writer]
  R --> V[project.viewer]
  W --> E[project.editor]
  V -->|ladder| E
  E -->|ladder| M[project.maintainer]
  M -.->|implied at the org and below| A[org.admin]
```

- `extends` and ladder edges form one graph. `RbacModel.init` refuses an `extends` to an unknown role, a cycle and a deny role joined to a permit role, then computes each role's closure. `project.maintainer` holds `project:settings`, `file:delete`, `file:edit`, `file:read` and `project:read`.
- The ladder `resourceTypes` keep the grants the ladder roles declare to orgs, projects and files, never other types. A check reports the effective rank per ladder in `decision.roles`, and a permission a higher rank would give is denied `role_too_low` instead of `no_access`.
- An implied role takes the assignment's scope and expiry and skips `assignable` and `scopeTypes`, so `org.admin` at `org:7` is maintainer at `org:7` and on every project and file under it. With `at: 'descendants'` it would be maintainer below the org only.
- A deny role subtracts its permissions at its scope and below and beats every permit, `$global` and other models included (reason `role_denied`).
- `grantsOf` follows `extends` and ladder edges. It does not list what a role hands out through `implies`.

Full rules: [Roles and permissions](../03-roles-and-permissions.md) and [Ladders, tags and implied roles](../06-ladders-tags-and-implied-roles.md).

## Variations

- **Promote on a ladder.** `assign(actor, { subject, role: 'project.maintainer', scope, replaceLadder: true })` revokes the subject's other `project` ladder roles at that scope in the same transaction, so one row stays.
- **Narrow a package's role.** Config role arrays concatenate, so redefining a package role adds grants. Drop one with `revoke: ['team:invitations.manage']` on the role.
- **Actions only at the container.** `{ permission: 'branch:create', grantedAt: ['project'] }` counts only for assignments made at a project, so a file-level share never gives it ([Provenance](../06-ladders-tags-and-implied-roles.md#provenance-grantedat)).
- **Add-ons on one role.** `{ permission: 'code:view', requiresTag: 'code' }` counts only when the assignment carries the tag `code` ([Tags](../06-ladders-tags-and-implied-roles.md#tags-requirestag)).
- **Clamp ranks by where they were granted.** A `cap` rule limits roles granted at files to `project.editor` ([Rules](../07-rules.md)).
- **Attribute rules on top of roles.** Conditions on the row or the request ("only during office hours") belong to [`@spinajs/authz-abac`](../../authz-abac/README.md), which votes next to RBAC.

## Pitfalls

- **A permission missing a scope type** makes every grant of a role that gives it fail with `escalation`, even for an admin: the guard checks the role's permissions at the grant's scope, and a type the permission does not list counts as not held.
- **A role without `scopeTypes`** may be assigned at `$global` and then reaches every resource. Set `scopeTypes` on every role meant for one kind of resource.
- **Implied roles count when a role is granted.** The guard checks every permission of `org.admin` and of the roles it implies at the org the grant names. That is why the project and file permissions list `org` in `types`, the ladder covers `org`, and the role implies `self-and-descendants`. With `at: 'descendants'` an org admin would not hold `project:settings` at the org itself, and granting `org.admin` to a colleague would fail with `escalation`.
- **Implied roles do not chain.** A role that is implied may not imply roles itself; the boot fails.
- **A deny role cannot take `relation`, `on`, `fields` or tags,** and it follows no `PermissionDef.implies`. Deny each permission by name or glob.
- **A broken role reload fails closed.** When roles change at run time and no longer compile, every RBAC vote fails until a reload succeeds; run `authz:check-config` before you change roles in production.

## See also

- [Roles and permissions](../03-roles-and-permissions.md)
- [Ladders, tags and implied roles](../06-ladders-tags-and-implied-roles.md)
- [Admin guard](../09-admin-guard.md)
- [Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md) in the authz recipes
- [Scope roles to an org and grant them to groups](02-scope-roles-to-an-org-and-its-groups.md)
