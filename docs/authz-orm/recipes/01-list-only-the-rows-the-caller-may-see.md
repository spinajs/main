# List only the rows the caller may see

A list screen must show the tasks the caller may read, and nothing else, without loading every row and checking it in code. Mark the query with `.accessible(permission)`: authz-orm turns the caller's grants into where conditions of the same SQL statement. `.within()` narrows the list to one project, and `.withAccess()` adds per-row "may edit / may delete" flags in the same query.

## When to use

- A list, a search or an export of an `@AccessResource` model must respect each caller's grants.
- The list screen shows per-row buttons (edit, delete) and must not run one check per row.
- A bulk update or delete must touch only the rows the caller may change.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-orm`, `@spinajs/authz-rbac`, `@spinajs/orm` and a driver
- The models declared with `@AccessResource` ([Declaring access resources](../04-access-resources.md))
- Every permission a list filters by declared `list: true`
- The `authz` tables migrated on the connection of your resource tables: see [Grant access on a project and reach every row below it](04-grant-on-a-parent-and-reach-every-row-below.md)

## Steps

1. Declare the list permissions and the roles. A project member reads the project and its tasks, and edits only the tasks they own; a project lead may do anything with them.

```ts
// config/authz.ts
export default {
  authz: {
    models: ['RbacModel'],
    permissions: {
      'project:read': { list: true },
      'task:read': { list: true },
      'task:update': { list: true },
      'task:delete': { list: true },
    },
    rbac: {
      roles: {
        'project.member': {
          scopeTypes: ['project'],
          grants: ['project:read', 'task:read', { permission: 'task:update', relation: 'owner' }, { permission: 'task:delete', relation: 'owner' }],
        },
        'project.lead': { scopeTypes: ['project'], grants: ['project:read', 'task:*'] },
      },
    },
  },
};
```

2. Mark every multi-row query with the permission it serves. `.accessible()` works on selects, updates and deletes; `.within()` narrows to a part of the tree; `.withAccess()` answers more permissions per row.
3. Put a filtered query inside another one when the list depends on a second resource: each marked sub-query gets its own filter.
4. Filter a child list by checking the parent first, then populating the children with their own mark.

```ts sample
import { authz, currentPrincipal } from '@spinajs/authz';
import { AccessResource, Owner, Parent } from '@spinajs/authz-orm';
import { HasMany, Model, ModelBase, Primary, Relation } from '@spinajs/orm';

@AccessResource('task')
@Model('tasks')
export class Task extends ModelBase<Task> {
  @Primary()
  public id!: number;

  @Parent('project')
  public project_id!: number;

  @Owner()
  public owner_id!: string;

  public title!: string;

  public status!: string;
}

@AccessResource('project')
@Model('projects')
export class Project extends ModelBase<Project> {
  @Primary()
  public id!: number;

  public name!: string;

  public archived!: boolean;

  @HasMany(Task, { foreignKey: 'project_id' })
  public Tasks!: Relation<Task, Project>;
}

/** Open tasks the caller may read; each JSON row carries $access: { 'task:update': boolean, 'task:delete': boolean }. */
export async function openTasks(projectId?: number) {
  const query = Task.where('status', 'open').accessible('task:read').withAccess(['task:update', 'task:delete']);
  if (projectId !== undefined) query.within({ type: 'project', id: String(projectId) });
  const tasks = await query;
  return tasks.map((task) => task.dehydrate());
}

/** One statement: the task filter outside, the project filter inside the IN ( SELECT ... ). */
export async function tasksOfActiveProjects() {
  const projects = Project.query().accessible('project:read').where('archived', false).select('id');
  return await Task.query().accessible('task:read').whereIn('project_id', projects);
}

export async function projectPage(id: number) {
  const project = await Project.getOrFail(id);
  await authz().assert(currentPrincipal(), 'project:read', project);
  // a member who may read the project but no task gets an empty list, not a 403
  await project.Tasks.populate(function () {
    this.accessible('task:read', { onNone: 'empty' });
  });
  return project;
}

/** Closes the reviewed tasks of a project that the caller may update; returns how many changed. */
export async function closeReviewed(projectId: number) {
  const result = await Task.update({ status: 'closed' }).where('status', 'review').within({ type: 'project', id: String(projectId) }).accessible('task:update');
  return result.RowsAffected;
}
```

5. Run the test suite with `APP_ENV=test`. A select of an `@AccessResource` model with no mark then throws `AuthzConfigError`, so a forgotten `.accessible()` fails CI instead of leaking rows.

```sh
APP_ENV=test npm test
```

## How it works

1. `.accessible('task:read')` only writes a mark on the builder (`query.Context.authz`). Nothing runs until the query is awaited.
2. On `await`, `AccessListMiddleware` asks the authz service for the access plan of `task:read` for the current principal: which grants could allow it, and where.
3. Each plan term becomes a where group. The RBAC term is an `EXISTS` over `authz_assignment` and `authz_resource_ancestor` ("the caller holds a role at this row or one of its ancestors"); the `owner` term compares `owner_id` with the caller's ids.
4. The caller's own conditions go into one group and the filter is ANDed after it, so an `orWhere()` of the caller cannot widen the result.
5. `.withAccess()` adds one `CASE WHEN ... THEN 1 ELSE 0 END` column per permission. The rows come back with `$access`, which equals what a single check of that row would answer.

A plan that cannot grant the permission at all is a `none` plan: `AccessDenied` (a 403 on a route), never a silently empty list, unless the mark says `{ onNone: 'empty' }`. Details: [Access lists](../01-access-lists.md), [Plan term compilers](../02-plan-term-compilers.md).

## Variations

- **Pass request facts to ABAC policies.** `.accessible('task:read', { env: { ip: req.ip } })` hands `env` to the models' list plans; see [`@spinajs/authz-abac`](../../authz-abac/README.md).
- **Read every row on purpose.** `.unscoped('nightly SLA report')` skips the filter and writes an audit entry with the reason; `authz().runAs(SYSTEM, reason, fn)` does the same for everything inside `fn`. See [Run code without a signed-in user](../../authz/recipes/03-run-code-without-a-user.md).
- **Readable fields per row.** `.withFields('task:read')` on a `SelectQueryBuilder` attaches each row's readable field set, which `redact()` from `@spinajs/authz` then applies; rows with the same grants share one batched decision ([Access lists](../01-access-lists.md#builder-methods)).
- **Let the database enforce it too.** On PostgreSQL, `@AccessResource('task', { rls: true })` and `spinajs authz:rls` write a migration with row level security policies built from the same plans ([Declaring access resources](../04-access-resources.md#important-behaviour)).
- **Catch it at edit time.** The ESLint rule `@spinajs/authz/require-accessible` of [`@spinajs/eslint-plugin-authz`](../../eslint-plugin-authz/README.md) flags the same queries the runtime guard flags.

## Pitfalls

- **A permission without `list: true` cannot filter.** `.accessible()` and `.withAccess()` throw `AuthzConfigError`. The boot also refuses `list: true` on a permission a grant can only decide by reading the row in code (a custom relation resolver).
- **`.within()` authorizes nothing.** It narrows; keep `.accessible()` next to it.
- **Joins and most relations are not filtered.** A join, a belongsTo or many-to-many `populate()` gets no filter, and a mark in their callbacks throws `AuthzConfigError`. Filter hasMany children in their populate callback, or load the related rows with their own marked query.
- **One permission per query.** A second `.accessible()` with another permission throws; split the query or use `.withAccess()` for the extra answers.
- **Do not use `.accessible()` for one row.** `Task.where('id', id).accessible(...)` turns a 403 into "not found". Load by primary key and check it: [Check a row before you create, change or delete it](02-check-a-row-before-you-change-it.md).
- **Recursive queries are refused.** A mark on a `withRecursive()` select throws: walk the tree level by level with marked queries.

## See also

- [Access lists](../01-access-lists.md)
- [The runtime guard](../07-runtime-guard.md)
- [Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md) in the authz recipes
- [Load related records](../../orm/recipes/02-load-related-records.md) and [Reuse query conditions](../../orm/recipes/07-reuse-query-conditions.md) in the ORM recipes
