# Change policies at run time

Config policies change with a deploy. Some rules must change while the app runs: security locks down one org during an incident, an org admin freezes billing for their org. Keep those policies in the database with `DbPolicyStore` and write them through `AuthzAdmin`, which checks the admin's permission, validates the policy as the model would load it, and makes every process reload.

## When to use

- Admins or support staff add and remove rules from a screen, without a deploy.
- A rule must hold only until a given moment: an incident lockdown, a promotion window.
- Local admins manage rules for their own org or project only.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-rbac` (for `DbAuthzAdminBackend`), `@spinajs/authz-abac`, `@spinajs/orm` with a driver
- The table `authz_policy`, created by the migration `AuthzAbac_2026_10_01_00_00_00` on the connection alias `authz` ([Database policy store](../06-database-policy-store.md#schema), [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md)).
- The admin permissions declared and granted: `authz:policies.manage` to write, `authz:policies.read` to list ([Policy administration](../07-policy-administration.md#configuration)).

## Steps

1. Configure the connection, the admin backend and the permissions. List the model you build in step 2 instead of `'AbacModel'`.

```ts
// config/authz.ts
export default {
  db: { Aliases: { authz: 'default' } },
  authz: {
    models: ['RbacModel', 'AppAbacModel'],
    admin: { backend: 'DbAuthzAdminBackend' },
    permissions: {
      'invoice:export': { types: ['org'] },
      'payout:create': { types: ['org'] },
      'authz:policies.manage': { types: ['org'] },
      'authz:policies.read': { types: ['org'] },
    },
    rbac: {
      roles: {
        'org-admin': { scopeTypes: ['org'], grants: ['authz:policies.manage', 'authz:policies.read'] },
      },
    },
  },
};
```

2. Build one model over the config policies and one `DbPolicyStore`, and register that same store instance as `PolicyStore`. `AuthzAdmin` writes to the store registered there; the model reads the one it holds. Run this before the authz domain boots.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { AuthorizationModel } from '@spinajs/authz';
import { AbacModel, ConfigPolicyStore, DbPolicyStore, PolicyStore } from '@spinajs/authz-abac';

export async function registerAbacWithDbPolicies(): Promise<void> {
  const configuration = await DI.resolve(Configuration);
  const written = new DbPolicyStore();
  const fromConfig = new ConfigPolicyStore(configuration.get<unknown[]>('authz.abac.policies') ?? []);
  const abac = new AbacModel({ stores: [fromConfig, written] });

  DI.register(Object.defineProperty(() => abac, 'name', { value: 'AppAbacModel' })).as(AuthorizationModel);
  DI.register(() => written).as(PolicyStore);
}
```

3. Write policies through `authz().admin()`. A dry run validates and checks permissions, then rolls back: use it for the "preview" button. `expiresAt` ends the rule on its own; a delete ends it early.

```ts sample
import { AuthzAdminFailure, authz } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import type { Policy } from '@spinajs/authz-abac';
import '@spinajs/authz-abac';

function lockdown(orgId: string, until: Date): Omit<Policy, 'source'> {
  return {
    id: `incident-lockdown-${orgId}`,
    effect: 'deny',
    permissions: ['invoice:export', 'payout:create'],
    scope: { type: 'org', id: orgId },
    reason: 'incident_lockdown',
    priority: 100,
    expiresAt: until,
  };
}

/** The error an admin screen shows next to the field, or undefined when the policy would be saved. */
export async function previewLockdown(admin: Principal, orgId: string, until: Date): Promise<{ code: string; field?: string } | undefined> {
  try {
    await authz().admin().putPolicy(admin, lockdown(orgId, until), { dryRun: true });
    return undefined;
  } catch (e) {
    if (e instanceof AuthzAdminFailure) return { code: e.code, field: e.field };
    throw e;
  }
}

export async function startLockdown(admin: Principal, orgId: string, until: Date): Promise<void> {
  await authz().admin().putPolicy(admin, lockdown(orgId, until), { reason: 'incident response' });
}

export async function orgPolicies(admin: Principal, orgId: string): Promise<readonly unknown[]> {
  const page = await authz().admin().list(admin, { kind: 'policies', scope: { type: 'org', id: orgId }, page: { limit: 100, offset: 0 } });
  return page.items;
}

export async function endLockdown(admin: Principal, orgId: string): Promise<void> {
  await authz().admin().deletePolicy(admin, `incident-lockdown-${orgId}`);
}
```

## How it works

```mermaid
sequenceDiagram
  participant App
  participant A as AuthzAdmin
  participant H as AbacPolicyHandler
  participant S as DbPolicyStore
  participant M as AbacModel
  App->>A: putPolicy(admin, policy)
  A->>H: validate: shape, then AbacModel.validate
  A->>A: admin holds authz:policies.manage at org:<id>
  A->>A: list guard, open the transaction, admin guard
  A->>H: apply
  H->>S: DELETE + INSERT authz_policy
  A->>A: commit, publish policy and policy:<id>
  A-->>M: invalidate: reload before the next check
```

- `AbacPolicyHandler` checks the policy the way `AbacModel` loads it: registered permissions, a parsable `when`, an id no other store uses. A stored policy can therefore never break a reload ([Policy administration](../07-policy-administration.md#policyput)).
- The permission is checked at the policy's `scope`, so an `org-admin` of `org:7` can write policies scoped to `org:7` or a node below it, and nothing else. A policy without scope needs the permission at `$global`.
- After the commit `AuthzAdmin` publishes the tags `policy` and `policy:<id>`. Every `AbacModel` reloads its stores before its next check. A process the change does not reach finds it at its next store check, within `authz.abac.cache.policiesCheckSeconds` (60 s).
- `expiresAt` is compared with the engine's clock on every check: the lockdown stops applying at that instant with no reload and no delete.

## Variations

- **Only denies at run time.** Add an `ActionHook` on `authz.admin.command` that refuses `policy.put` of a permit; permits then stay in reviewed config ([Product rule on policies](../07-policy-administration.md#product-rule-on-policies-a-before-hook)).
- **Several commands, one transaction.** `authz().admin().execute(admin, [{ kind: 'policy.put', policy }, { kind: 'policy.delete', id }])` applies all or nothing, and `idempotencyKey` makes a retried request safe ([Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md)).
- **Over HTTP.** `@spinajs/authz-http-admin` exposes the same commands as REST endpoints for an admin UI.
- **In memory for tests.** `MemoryPolicyStore` with `MemoryAuthzAdminBackend` runs the same commands without a database: [Test policies and explain their decisions](05-test-and-explain-policies.md).

## Pitfalls

- **Two store instances.** `new DbPolicyStore()` passed to the model and another registered as `PolicyStore` means the model never reads what admins write. Register the instance the model holds.
- **No writable store, no commands.** A model built from `authz.abac.stores: ['DbPolicyStore']` registers nothing as `PolicyStore`, so `policy.put` fails with `AuthzConfigError`. Build the model as in step 2.
- **A scoped policy on a list permission is refused.** A policy with a `scope` needs the row's ancestors, which a `list: true` permission cannot ask per row: `policy.put` fails with `not_list_filterable`.
- **`expiresAt` must lie in the future.** A past instant is `invalid_command` on `policy.expiresAt`; delete the policy instead.
- **Replace means replace.** `policy.put` with an existing id stores the whole new policy; fields you leave out are gone.
- **Do not wrap admin calls in `db.transaction()`.** `DbAuthzAdminBackend` runs its own transaction on the `authz` connection and refuses to run inside one.

## See also

- [Database policy store](../06-database-policy-store.md)
- [Policy administration](../07-policy-administration.md)
- [AuthzAdmin](../../authz/10-authz-admin.md) in authz
- [Database storage](../../authz-rbac/02-database-storage.md) in authz-rbac
