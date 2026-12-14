# Grant access on a project and reach every row below it

Give a user the `project.editor` role on project 3, and every folder and document inside it, at any depth, follows. Declare the parent columns with `@Parent`; authz-orm keeps a closure table of every row's ancestors in your database, and checks and lists read it with one indexed lookup. The grants themselves are rows on the same connection, written through `AuthzAdmin`.

## When to use

- Your data is a tree: org, project, folder, document; workspace, board, card.
- Access is given on a container ("editor of this project") rather than on each row.
- Grants change at run time: invitations, transfers, temporary access.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-orm`, `@spinajs/authz-rbac`, `@spinajs/orm`, a driver, `@spinajs/orm-cli` for migrations
- The resource tables and the authz tables on one database: the list filter joins them in one statement
- The permission `authz:assignments.manage` for whoever hands out roles ([AuthzAdmin](../../authz/10-authz-admin.md#permissions))

## Steps

1. Point the `authz` alias at the connection of your tables, store grants in the database, and define roles per scope type. `scopeTypes` says where a role may be given.

```ts
// config/app.ts
export default {
  db: {
    Connections: [{ Name: 'main', Driver: 'orm-driver-postgres', Database: 'app' }],
    DefaultConnection: 'main',
    Aliases: { authz: 'main' },
  },
  authz: {
    models: ['RbacModel'],
    admin: { backend: 'DbAuthzAdminBackend' },
    permissions: {
      'authz:assignments.manage': {},
      'doc:read': { list: true },
      'folder:read': { list: true },
    },
    rbac: {
      roles: {
        'project.viewer': { scopeTypes: ['project'], grants: ['project:read', 'folder:read', 'doc:read'] },
        'project.editor': { scopeTypes: ['project'], grants: ['project:read', 'folder:*', 'doc:*'] },
        'project.lead': { scopeTypes: ['project'], grants: ['project:*', 'folder:*', 'doc:*', 'authz:assignments.manage'] },
      },
    },
  },
};
```

2. Apply the migrations. They create `authz_resource_ancestor` and `authz_resource_lock` (authz-orm) and the assignment tables (authz-rbac) next to your own tables. The app refuses to boot while one is pending.

```sh
npx spinajs migrate-up
```

3. Declare the tree. A self-referencing `@Parent` gives folders any depth; a model can have several parent columns.

4. Grant a role at a project with `AuthzAdmin`, and read through it. The grant is one row; it reaches every folder and document below the project.

```ts sample
import { authz, currentPrincipal } from '@spinajs/authz';
import { AccessResource, Parent } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import '@spinajs/authz-rbac';

@AccessResource('project')
@Model('projects')
export class Project extends ModelBase<Project> {
  @Primary()
  public id!: number;

  @Parent('org')
  public org_id!: number;

  public name!: string;
}

@AccessResource('folder')
@Model('folders')
export class Folder extends ModelBase<Folder> {
  @Primary()
  public id!: number;

  // NULL for a top-level folder of the project
  @Parent('folder', { nullable: true })
  public parent_id!: number | null;

  @Parent('project')
  public project_id!: number;

  public name!: string;
}

@AccessResource('doc')
@Model('docs')
export class Doc extends ModelBase<Doc> {
  @Primary()
  public id!: number;

  @Parent('folder')
  public folder_id!: number;

  public title!: string;
}

export async function inviteEditor(projectId: number, userId: string) {
  return await authz()
    .admin()
    .assign(currentPrincipal(), {
      subject: { type: 'user', id: userId },
      role: 'project.editor',
      scope: { type: 'project', id: String(projectId) },
    });
}

/** Every document of the project the caller may read, at any folder depth. */
export async function projectDocs(projectId: number) {
  return await Doc.query().within({ type: 'project', id: String(projectId) }).accessible('doc:read');
}

export async function renameDoc(id: number, title: string) {
  const doc = await Doc.getOrFail(id);
  await authz().assert(currentPrincipal(), 'doc:update', doc);
  doc.title = title;
  await doc.update();
}
```

## How it works

`AncestorObserver` watches every ORM write of an `@AccessResource` model and keeps `authz_resource_ancestor` right in the write's transaction. For a document 9 in folder 5, inside folder 2 of project 3 of org 1, the table holds:

| `resource` | `ancestor` | `depth` |
| --- | --- | --- |
| `doc:9` | `folder:5` | 1 |
| `doc:9` | `folder:2` | 2 |
| `doc:9` | `project:3` | 3 |
| `doc:9` | `org:1` | 4 |

```mermaid
sequenceDiagram
  participant App
  participant List as AccessListMiddleware
  participant Service as AuthzService
  participant DB as Database
  App->>List: Doc.query().within(project 3).accessible('doc:read')
  List->>Service: accessPlan(me, 'doc:read', 'doc')
  Service-->>List: rbac.assignment term for the roles that grant doc:read
  List->>DB: SELECT docs WHERE EXISTS (assignment of mine at the row or an ancestor) AND EXISTS (project 3 among the ancestors)
  DB-->>App: the documents below project 3 the caller may read
```

- A **check** of `doc:9` reads its four ancestors and RBAC looks for the caller's assignments at `doc:9`, each ancestor and `$global`.
- A **list** compiles the same rule to SQL: an `EXISTS` that joins `authz_assignment` with `authz_resource_ancestor`. Nothing recurses at query time.
- `AuthzAdmin.assign()` checks that the actor holds `authz:assignments.manage` at the project, runs the admin guard (no escalation, no self-lockout), writes the row in a `DbAuthzAdminBackend` transaction and drops cached decisions for the subject.

Details: [The ancestor table](../06-ancestor-table.md), [The `authz` connection and records](../03-authz-connection-and-records.md), [Assigning roles](../../authz-rbac/04-assigning-roles.md).

## Variations

- **Give a team access.** Grant the role to a subject set, `{ set: { role: 'team.member', scope: { type: 'team', id: '7' } } }`, and every member of team 7 holds it at the project ([Teams, groups and other subject sets](../../authz-rbac/04-assigning-roles.md#teams-groups-and-other-subject-sets)).
- **Temporary access.** `expiresAt` on the grant ends it without a job; checks and lists compare it with the clock.
- **Settings per org.** Register `DbScopeAttributeStore` under `ScopeAttributeStore` and `WritableScopeAttributeStore`, declare `authz.scopes.attributes.org`, and conditions read `scope.org.*` of the nearest org ancestor ([Register the database scope attribute store](../03-authz-connection-and-records.md#register-the-database-scope-attribute-store)).
- **Keep the audit trail in a table.** Register `DbDecisionAudit` from `@spinajs/authz-orm/audit` as the `DecisionAudit` and set `authz.audit.service: 'DbDecisionAudit'` ([Database audit](../08-database-audit.md)).
- **Grants on several chains.** A folder with `@Parent('folder')` and `@Parent('project')` has both chains as ancestors; a grant on any node of either reaches it.

## Pitfalls

- **One database for everything.** The domain boot fails with `AuthzConfigError` when an `@AccessResource` model uses another connection than the one `db.Aliases.authz` names. `authz.rbac.connection` and `authz.admin.connection` are read by no package.
- **`AuthzAdmin` opens its own transaction.** With `DbAuthzAdminBackend`, calling `assign()` inside `db.transaction()` throws `AuthzConfigError`; run it after your transaction commits.
- **Rows written past the ORM have no ancestors.** Raw SQL, `driver.insert()` and imports skip the observer, so grants on parents do not reach those rows until you rebuild the table ([Move, delete and import rows without breaking access](05-move-delete-and-import-rows.md)).
- **One resource type per table, one key column per model.** The boot refuses two types on one table and an `@AccessResource` model with a composite primary key.
- **Role names and `scopeTypes` must fit.** Granting `project.editor` at an org fails with `wrong_scope_type`; define an org role for that.

## See also

- [The ancestor table](../06-ancestor-table.md)
- [Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md) in the authz recipes
- [Database storage](../../authz-rbac/02-database-storage.md) in authz-rbac
- [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md) in the ORM recipes
