# Seed the roles new users, orgs and operators start with

Give the first administrator a role from the command line, give every new user and every anonymous caller a default role from config, and make the creator of a new org its owner in code. Role definitions need no seeding: they live in `authz.rbac.roles`. What you seed are assignments.

## When to use

- A fresh deployment has no administrator, and nobody can grant the first role through the app.
- Every new account should start with the same role, and anonymous visitors with a read-only one.
- A background service account needs fixed rights without a row in the database.
- Creating an org (a workspace, a tenant) must make its creator the owner, and the org must never lose its last owner.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-rbac`; `@spinajs/users` for default roles of new users.
- The RBAC tables migrated and `authz.admin.backend: 'DbAuthzAdminBackend'` ([Keep role assignments in the database](03-keep-assignments-in-the-database.md)).

## Steps

1. Define the roles and the config assignments. `defaultRoles`, `anonymousRoles` and `serviceRoles` are held at `$global`, so their roles must be allowed there: a role whose `scopeTypes` leave out `'$global'` fails the boot.

```ts sample
const config = {
  authz: {
    models: ['RbacModel'],
    permissions: {
      'org:create': { types: ['org'] },
      'org:read': { types: ['org'] },
      'org:manage': { types: ['org'] },
      'invoice:export': { types: ['org'] },
      'authz:assignments.manage': { types: ['org'] },
    },
    rbac: {
      roles: {
        operator: { scopeTypes: ['$global'], grants: ['*'], description: 'Full access for the people who run the deployment' },
        member: { scopeTypes: ['$global'], grants: ['org:create'] },
        guest: { scopeTypes: ['$global'], grants: [] },
        'billing.sync': { scopeTypes: ['$global'], grants: ['invoice:export'] },
        'org.owner': { scopeTypes: ['org'], grants: ['org:read', 'org:manage', 'authz:assignments.manage'] },
      },
      defaultRoles: ['member'],
      anonymousRoles: ['guest'],
      serviceRoles: { 'service:billing-sync': ['billing.sync'] },
    },
    admin: {
      backend: 'DbAuthzAdminBackend',
      guard: { keepHolders: [{ role: 'org.owner', scopeType: 'org' }] },
    },
  },
};

export default config;
```

2. Create the first operator once per environment. The CLI acts as `SYSTEM`, so the admin guard does not stop it; validation (unknown role, `scopeTypes`) still runs. Running it again changes nothing: the same subject, role and scope keep one row.

```sh
npx spinajs authz:assign user:5f0c2a7e-0d4b-4a3e-9c1f-2b8d7e6a1c90 operator
```

3. Seed operators from a deploy script instead, when their ids live in your infrastructure config. One batch grants them all or none.

```ts sample
import { AuthzAdminFailure, GLOBAL, SYSTEM, authz } from '@spinajs/authz';
import type { AuthzCommand } from '@spinajs/authz';
import '@spinajs/authz-rbac';

export async function seedOperators(userIds: readonly string[]): Promise<void> {
  const commands: AuthzCommand[] = userIds.map((id) => ({ kind: 'assignment.grant', subject: { type: 'user', id }, role: 'operator', scope: GLOBAL }));
  const results = await authz().admin().execute(SYSTEM, commands, { reason: 'deploy: seed operators' });
  for (const r of results) {
    if (!r.ok) throw new AuthzAdminFailure(r.error.code, r.error.message, r.error.field);
  }
}
```

4. Make the creator of an org its owner. The creator holds nothing on an org that does not exist yet, so check `org:create` as the creator, then grant the fixed owner role as `SYSTEM`. Grant before the row: a crash in between leaves an assignment to a missing org, never an org without an owner.

```ts sample
import { GLOBAL, SYSTEM, authz, principalKey } from '@spinajs/authz';
import type { PrincipalRef } from '@spinajs/authz';
import '@spinajs/authz-rbac';

export async function createOrg(orgId: string, insertOrg: () => Promise<void>): Promise<void> {
  const actor = authz().current();
  await authz().assert(actor, 'org:create', GLOBAL);

  const owner: PrincipalRef = { type: actor.type, id: actor.id };
  const scope = { type: 'org', id: orgId };
  const reason = `org:create by ${principalKey(owner)}`;
  await authz().admin().assign(SYSTEM, { subject: owner, role: 'org.owner', scope }, { reason });

  try {
    await insertOrg();
  } catch (e) {
    await authz().admin().execute(SYSTEM, [{ kind: 'assignment.revokeWhere', scope, subject: owner, role: 'org.owner' }], { reason: `${reason} (undo)` });
    throw e;
  }
}
```

5. Hand ownership over as the signed-in owner, not as `SYSTEM`, so the guard runs. Grant the new owner first and revoke the old one in the same batch; `keepHolders` refuses any batch that would leave the org without an owner.

```ts
await authz().admin().execute(authz().current(), [
  { kind: 'assignment.grant', subject: newOwner, role: 'org.owner', scope: org },
  { kind: 'assignment.revokeWhere', scope: org, subject: oldOwner, role: 'org.owner' },
]);
```

## How it works

- `defaultRoles` is read by `@spinajs/users`: `create()` grants these roles at `$global` to a user created without explicit roles, through `AuthzAdmin`. Its `DefaultRolesBootCheck` refuses a role that is unknown, not assignable or not allowed at `$global` when the root domain boots ([Default roles](../../users/12-default-roles.md)).
- `anonymousRoles` and `serviceRoles` are config assignments: the model adds them to every anonymous caller and to the named principal at `$global`. They are not rows, so `AuthzAdmin` and `authz:revoke` cannot remove them, and the holders list does not show them.
- `SYSTEM` is allowed every admin command and skips the guard. Use it only where your code, not the caller, decides the role: a seed script, the owner of a new org.
- `keepHolders` makes `DefaultAdminGuard` check every scope of type `org` a command takes an owner from; the batch fails with `last_holder` when none would be left.

## Variations

- **Roles chosen at sign-up.** `create(data, roles)` of `@spinajs/users` takes explicit roles instead of `defaultRoles` ([Create users and invite them](../../users/recipes/01-create-and-invite-users.md)).
- **Teams.** `@spinajs/teams` creates a team with its creator as `team.owner` and ships the `keepHolders` rule for it ([Create a team and manage its members](../../teams/recipes/01-create-a-team-and-manage-members.md)).
- **Temporary seed access.** `authz:assign user:42 operator -e 2030-01-31` or `expiresAt` on the command ends the grant on its own.
- **Retried requests.** Pass `idempotencyKey` in the options of `createOrg`'s admin calls, one key per call and attempt of the user: `<action id>:assign`, `<action id>:undo`. With one key for both, the undo answers with the stored first result and removes nothing.

## Pitfalls

- **`'*'` grants every permission, of every package, now and later.** Keep it for operators; build every other role from named permissions.
- **Users created before `defaultRoles` was set keep no role.** The list applies when a user is created; grant the role to existing users with a seed batch.
- **`serviceRoles` keys are `<type>:<id>`.** `{ 'service:billing-sync': [...] }` gives the roles to the principal `{ type: 'service', id: 'billing-sync' }` only.
- **`SYSTEM` on behalf of a user is a hole.** A handler that grants a role the caller picked must act as the caller, so escalation checks run.

## See also

- [Assigning roles](../04-assigning-roles.md)
- [Admin guard](../09-admin-guard.md)
- [CLI commands](../13-cli-commands.md)
- [Run code without a signed-in user](../../authz/recipes/03-run-code-without-a-user.md) in the authz recipes
