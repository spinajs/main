# List only the rows the caller may see

A list route cannot check rows one by one: `GET /tasks` must return the tasks of the projects the caller works on, and nothing else, in one query. Guard the route at the type level with `@Access`, then let `.accessible()` turn the caller's grants into the `WHERE` of the list, with per-row action flags and per-row field sets on top.

## When to use

- A list or search route returns rows of a resource that grants cover only partly.
- A table needs per-row "can edit" and "can delete" flags without one check per row.
- The fields a caller may read differ from row to row.
- An export or report must read every row on purpose, and that must be on record.

## What you need

- Packages: `@spinajs/authz-http`, `@spinajs/authz-orm`, `@spinajs/authz-rbac`, `@spinajs/orm`, `@spinajs/http`
- `@AccessResource` models and the ancestor table, as in [Check the record a route works on](02-check-the-record-a-route-works-on.md).
- `list: true` on every permission a list filters by ([Access lists](../../authz-orm/01-access-lists.md#configuration)).

## Steps

1. Declare the list permissions. `fields: true` lets a grant carry field globs; here members do not see the internal note, the lead of the project does.

```ts
// config/authz.ts
export default {
  authz: {
    permissions: {
      'project:read': {},
      'task:read': { list: true, fields: true },
      'task:update': { list: true },
      'task:delete': { list: true },
      'task:export': {},
    },
    models: ['RbacModel'],
    rbac: {
      roles: {
        'project.member': {
          scopeTypes: ['project'],
          grants: ['project:read', { permission: 'task:read', fields: { read: ['*', '!internal_note'] } }, { permission: 'task:update', relation: 'owner' }],
        },
        'project.lead': {
          extends: ['project.member'],
          scopeTypes: ['project'],
          grants: ['task:read', 'task:update', 'task:delete'],
        },
        accountant: { grants: ['task:export'] },
      },
    },
  },
};
```

2. Write the list routes. `@Access` without an extractor checks the type: a caller with no grant on any task gets 403 before the query runs. `.accessible()` filters the rows, `.withAccess()` adds the flags, and `fields: 'filter-rows'` gives each row its own read set.

```ts sample
import { Access, Unscoped, fromParam } from '@spinajs/authz-http';
import { AccessResource, Owner, Parent } from '@spinajs/authz-orm';
import { BaseController, BasePath, Get, Ok, Param } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('project')
@Model('projects')
export class Project extends ModelBase<Project> {
  @Primary()
  public id!: number;

  public name!: string;
}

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

  public internal_note!: string;
}

@BasePath('tasks')
export class TasksController extends BaseController {
  // Rows: the open tasks of every project the caller holds a role on.
  // $access: { 'task:update': boolean, 'task:delete': boolean } per row.
  @Get('/')
  @Access('task:read', { fields: 'filter-rows' })
  public async open() {
    return new Ok(await Task.where('status', 'open').accessible('task:read').withAccess(['task:update', 'task:delete']));
  }

  // The project is checked by the route, its tasks by the list filter.
  @Get('project/:projectId')
  @Access('project:read', { resource: fromParam('projectId', 'project') })
  public async ofProject(@Param() projectId: string) {
    return new Ok(await Task.query().within({ type: 'project', id: projectId }).accessible('task:read'));
  }

  // Reads every task on purpose; the reason goes to the audit.
  @Get('export')
  @Access('task:export')
  @Unscoped('accounting export of every task')
  public async export() {
    return new Ok(await Task.query());
  }
}
```

3. Read the answer of `GET /tasks` for a member of project 3 who is lead of project 5:

```json
[
  { "id": 41, "project_id": 3, "owner_id": "u1", "title": "Fix login", "status": "open", "$access": { "task:update": true, "task:delete": false } },
  { "id": 42, "project_id": 3, "owner_id": "u2", "title": "New logo", "status": "open", "$access": { "task:update": false, "task:delete": false } },
  { "id": 57, "project_id": 5, "owner_id": "u9", "title": "Budget", "status": "open", "internal_note": "waits for Q3", "$access": { "task:update": true, "task:delete": true } }
]
```

## How it works

- **Type-level route check.** `@Access('task:read')` checks `{ type: 'task' }`. RBAC counts assignments below the type too, so a role on one project answers a conditional allow, and the route runs. The decision's residual stays in `req.storage.AuthzDecision`; no row is loaded.
- **The list filter.** `.accessible('task:read')` asks the engine for the access plan of the caller and compiles it into where conditions of the same query: the tasks below projects the caller holds a role on, AND NOT any deny ([Access lists](../../authz-orm/01-access-lists.md#how-it-works)). The caller's own `where('status', 'open')` stays in its own group, so an `OR` in it cannot escape the filter.
- **Per-row flags.** `.withAccess([...])` adds one `CASE WHEN` column per permission and moves the answers into `row.$access`. They equal what `POST /user/access/checks` answers for that row.
- **Per-row field sets.** `fields: 'filter-rows'` marks the request; `.accessible()` then groups the rows by the grants that match them, asks one batched check per group, and attaches the group's read set to each row. For a caller whose role grants every row, each row is checked on its own in that batch. `AuthzFieldsMiddleware` filters each row with its own set, and with the route decision's set where a row has none.
- **Audited bypass.** `@Unscoped(reason)` writes an `unscoped` audit entry after the policies pass, and tells the runtime guard that the route's selects without `.accessible()` are deliberate.

### Per-row field sets

| Option | What each row keeps |
| --- | --- |
| `fields: 'none'` (default) | Everything the action returns. |
| `fields: 'filter'` | The read set of the route's decision, the same for every row. |
| `fields: 'filter-rows'` | The read set of the grants that match the row, where `.accessible()` (or `.withFields()`) computed one; else the route decision's set. |

`neverRead` is subtracted in all filtered cases.

## Variations

- **Row field sets outside a route option.** `.withFields('task:read')` attaches the same per-row read sets without `fields: 'filter-rows'`, for code that filters with `redact()` from `@spinajs/authz` itself.
- **"No access" as an empty list.** `.accessible('task:read', { onNone: 'empty' })` returns no rows instead of throwing `AccessDenied` when the caller has no grant at all; use it for child lists inside `populate()`.
- **Bulk writes.** `Task.update({ status: 'archived' }).where('status', 'done').accessible('task:update')` changes only the rows the caller may update ([Access lists](../../authz-orm/01-access-lists.md#archive-the-done-tasks-the-caller-may-update)).
- **Request facts for ABAC.** `.accessible(permission, { env })` passes request facts to ABAC conditions ([Policies](../../authz-abac/02-policies.md)).

## Pitfalls

- **A list without `.accessible()` returns every row.** The route's type-level check only says "some rows". In the `test` env the runtime guard throws on such a select, in `development` it warns, in production it is off ([The runtime guard](../../authz-orm/07-runtime-guard.md)).
- **A single-row read inside a type-level route is flagged too.** With a conditional decision no check covered that row; use an extractor on a single-record route ([Check the record a route works on](02-check-the-record-a-route-works-on.md)).
- **`list: true` is required.** `.accessible()` and `.withAccess()` throw `AuthzConfigError` for a permission without it, and the boot refuses `list: true` on a permission that a model can grant only by reading the row.
- **`.within()` narrows, it does not authorize.** Keep `.accessible()` next to it.
- **Relations are filtered only where you mark them.** `populate('tasks')` of a project returns every task; mark the populate callback with `.accessible()`.
- **`$access` is a field.** A read set that lists fields one by one drops `$access` unless it names it.

## See also

- [Access lists](../../authz-orm/01-access-lists.md) in authz-orm
- [Field filters](../06-field-filters.md)
- [Protecting routes](../01-protecting-routes.md#conditional-allows)
- [Show each caller only the fields they may read and write](01-filter-fields-by-grant.md)
- [Show only the actions the caller may take](05-show-only-allowed-actions.md)
