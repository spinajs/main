# Keep role assignments in the database

Store who holds which role, the subject set closure, share links and admin-written rules in SQL tables, and write them through `AuthzAdmin` in one transaction per batch. Role definitions stay in config: the database holds assignments, not roles.

## When to use

- A production app: assignments must survive restarts and be shared by every node.
- Admins grant and revoke roles at run time, and other nodes must stop honouring a revoked role quickly.
- You want the authz tables in their own database, apart from the app's data.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-rbac`, `@spinajs/orm` and an ORM driver such as `@spinajs/orm-sqlite` or `@spinajs/orm-postgres`.
- A connection in `db.Connections` ([ORM configuration](../../orm/README.md)).
- For several nodes: [`@spinajs/authz-cache`](../../authz-cache/README.md) for the cross-node change bus, and `@spinajs/cache-orm` or `@spinajs/cache-redis` to carry its messages.

## Steps

1. Point the `authz` connection alias at a connection and switch the admin backend to the database. The DB stores for assignments, membership and links are the defaults; add `DbRuleStore` when admins write rules at run time.

```ts sample
const config = {
  db: {
    // 'authz-db' is declared in db.Connections; leave Aliases out to keep the tables on 'default'.
    Aliases: { authz: 'authz-db' },
  },
  authz: {
    models: ['RbacModel'],
    admin: { backend: 'DbAuthzAdminBackend' },
    rbac: {
      stores: { rules: ['ConfigRuleStore', 'DbRuleStore'] },
      cache: { assignmentsTtlSeconds: 30 },
    },
    bus: { service: 'MessageBusChangeBus' },
  },
};

export default config;
```

2. Create the tables. The package ships migrations on the `authz` connection; the app and the CLI refuse to boot while one is pending.

```sh
npx spinajs migrate-up
```

3. Import `@spinajs/authz-rbac` before the `Orm` resolves, so its records bind, then boot the ORM before authz. A write before the `Orm` resolved fails with `AuthzConfigError`.

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { AuthzService } from '@spinajs/authz';
import '@spinajs/authz-rbac';

export async function bootAuthz(): Promise<void> {
  await DI.resolve(Orm);
  await DI.resolve(AuthzService);
}
```

4. Write assignments only through `AuthzAdmin` or the CLI, never with SQL or the records. Run the call after your own transaction commits: the backend opens its own transaction and refuses to nest inside one on the same connection. Here the actor is an org admin who holds `authz:assignments.manage` at the org.

```ts sample
import { authz } from '@spinajs/authz';
import type { Assignment } from '@spinajs/authz-rbac';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('projects')
export class Project extends ModelBase<Project> {
  @Primary()
  public id!: string;

  public org_id!: string;

  public name!: string;
}

export async function createProject(project: Project, maintainerId: string): Promise<Assignment> {
  await Project.transaction(async () => {
    await project.insert();
  });

  return authz().admin().assign(authz().current(), {
    subject: { type: 'user', id: maintainerId },
    role: 'project.maintainer',
    scope: { type: 'project', id: project.id },
  }, { reason: 'project created' });
}
```

5. After a manual repair or a restore from backup, check the subject set closure against the assignments, and rebuild it when it differs:

```sh
npx spinajs authz:membership-verify
npx spinajs authz:membership-rebuild
```

## How it works

```mermaid
sequenceDiagram
  participant App
  participant Admin as AuthzAdmin
  participant B as DbAuthzAdminBackend
  participant S as DbAssignmentStore
  participant DB as authz connection
  participant Bus as MessageBusChangeBus
  App->>Admin: assign(actor, grant)
  Admin->>B: transaction(domain, fn)
  B->>DB: BEGIN, lock the authz_version row
  B->>S: write the assignment
  S->>DB: INSERT or UPDATE authz_assignment
  S->>DB: bump authz_version
  B->>DB: COMMIT
  Admin->>Bus: change tags
  Bus->>App: every node drops cached assignments
```

- `RbacModel.init` registers the store classes `authz.rbac.stores.*` names; the DB stores inject the `Orm` and query records bound to the `authz` alias.
- `DbAuthzAdminBackend` locks the domain's `authz_version` row first, so the batches of one domain run one after another; other domains do not wait.
- Granting the same subject, role and scope again updates tags, expiry and grantor and keeps the row's id.
- Reads keep only rows live at the check's instant; expired rows stay in the table and grant nothing.
- Each node caches a subject's rows for `authz.rbac.cache.assignmentsTtlSeconds`. The local commit drops them at once; `MessageBusChangeBus` carries the change to the other nodes.

Tables, indexes and every error: [Database storage](../02-database-storage.md).

## Variations

- **One database for everything.** Leave `db.Aliases.authz` unset: the package config of `@spinajs/authz-orm` maps it to `default`. Keep it on the database of your `@AccessResource` tables when lists use `.accessible()`: the list filter joins them with `authz_assignment` ([The authz connection](../../authz-orm/03-authz-connection-and-records.md)).
- **A rule on every write.** Subclass `DbAssignmentStore`, check in `assign()`, call `super.assign()`, and name the subclass in `authz.rbac.stores.assignments` ([A store with an extra rule](../02-database-storage.md#a-store-with-an-extra-rule-custom-implementation)).
- **Role definitions from another source.** Implement `RoleStore` (`load()` and `version()`) and name it in `authz.rbac.stores.roles`; the model reloads when `version()` changes ([Custom stores](../11-custom-stores.md#rolestore-roles-from-a-json-file-managed-by-another-team)).
- **A check that must see the latest grant.** Declare the permission `consistency: 'fresh'`; its checks read the store instead of the cache ([Fresh checks](../05-check-resolution.md#fresh-checks)).
- **Tests without a database.** The memory stores (`MemoryAdminAssignmentStore`, `MemoryMembershipStore`) with `MemoryAuthzAdminBackend` run the same model in a test ([Custom stores](../11-custom-stores.md#shipped-implementations)).

## Pitfalls

- **`authz.rbac.connection` does nothing.** Only `db.Aliases.authz` moves the tables.
- **The memory backend is the default.** Without `authz.admin.backend: 'DbAuthzAdminBackend'`, writes to the DB stores fail: they write only inside that backend's transaction.
- **`AuthzAdmin` inside `transaction()` on the authz connection** throws `AuthzConfigError`. Commit your rows first, as in step 4.
- **Other nodes keep a revoked role** until the change reaches them or their cache entry expires. Without `MessageBusChangeBus`, keep `assignmentsTtlSeconds` short.
- **An unreadable `expires_at`** (a hand-written value, a MySQL zero date) is not read as "never": checks that load the row deny with `model_error`. Write `NULL` for no expiry.

## See also

- [Database storage](../02-database-storage.md)
- [CLI commands](../13-cli-commands.md)
- [Drop cached decisions on every process](../../authz-cache/recipes/01-drop-cached-decisions-on-every-process.md) in authz-cache
- [Deploy migrations](../../orm/31-running-migrations.md#deploying-migrations)
