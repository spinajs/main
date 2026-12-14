# Check a row before you create, change or delete it

authz-orm does not authorize writes by itself: an `update()` or `destroy()` of a model runs whatever the caller may do. Load the row by its primary key, check the permission on that row, then write. A new row is checked on the parent it will live under, and a move is checked on both ends.

## When to use

- A service method edits, deletes or moves one record on behalf of the signed-in user.
- A route creates a record under a project, folder or org.
- A grant depends on the row (`owner`, `assignee`), so a check without the row is not enough.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-orm`, `@spinajs/orm`; `@spinajs/authz-http` for the route variant
- The model declared with `@AccessResource`. Its type gets the permissions `<type>:read`, `<type>:create`, `<type>:update` and `<type>:delete` ([Single-object checks](../05-single-object-checks.md))
- Roles that grant them, for example the `project.member` and `project.lead` roles of [List only the rows the caller may see](01-list-only-the-rows-the-caller-may-see.md), with `task:create` added to the member

## Steps

1. **Change a row.** Load it by primary key and `assert()` the permission with the row itself. The engine reads the row's ancestors and settles `owner` against the loaded `owner_id`.
2. **Delete a row.** The same, with `task:delete`. Deleting the row also drops its ancestor links and every grant held at its scope ([Move, delete and import rows without breaking access](05-move-delete-and-import-rows.md)).
3. **Create a row.** It has no id yet: check `task:create` on the parent ref, `{ type: 'project', id }`.
4. **Move a row.** Writing a `@Parent` column moves the row and everything below it. Check `task:update` on the row and `task:create` on the new parent.

```ts sample
import { authz, currentPrincipal } from '@spinajs/authz';
import { AccessResource, Owner, Parent } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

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

export async function renameTask(id: number, title: string) {
  const task = await Task.getOrFail(id);
  await authz().assert(currentPrincipal(), 'task:update', task);
  task.title = title;
  await task.update();
  return task;
}

export async function deleteTask(id: number) {
  const task = await Task.getOrFail(id);
  await authz().assert(currentPrincipal(), 'task:delete', task);
  await task.destroy();
}

export async function createTask(projectId: number, title: string) {
  const me = currentPrincipal();
  await authz().assert(me, 'task:create', { type: 'project', id: String(projectId) });
  return await Task.create({ project_id: projectId, owner_id: me.id, title, status: 'open' });
}

export async function moveTask(id: number, projectId: number) {
  const me = currentPrincipal();
  const task = await Task.getOrFail(id);
  await authz().assert(me, 'task:update', task);
  await authz().assert(me, 'task:create', { type: 'project', id: String(projectId) });
  task.project_id = projectId;
  await task.update();
  return task;
}
```

5. **On a route, let `@Access` check before the handler.** `fromModel(Task, 'id')` hands the engine the URL id as the task. When a grant needs the row (the member's `owner` grant), the check loads it as `SYSTEM` and settles the relation, so a caller without access gets a 403 before your code runs.

```ts sample
import { Access, fromModel } from '@spinajs/authz-http';
import { AccessResource, Owner, Parent } from '@spinajs/authz-orm';
import { BaseController, BasePath, Del, Ok, Param } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('task')
@Model('tasks')
export class Task extends ModelBase<Task> {
  @Primary()
  public id!: number;

  @Parent('project')
  public project_id!: number;

  @Owner()
  public owner_id!: string;
}

@BasePath('tasks')
export class TasksController extends BaseController {
  @Del(':id')
  @Access('task:delete', { resource: fromModel(Task, 'id') })
  public async remove(@Param() id: number) {
    const task = await Task.getOrFail(id);
    await task.destroy();
    return new Ok({ id });
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant App
  participant Service as AuthzService
  participant Adapter as OrmResourceAdapter
  participant DB as authz connection
  App->>Service: assert(me, 'task:update', task)
  Service->>Adapter: refOf(task)
  Adapter-->>Service: task:42
  Service->>Adapter: ancestors(task:42)
  Adapter->>DB: row exists, then authz_resource_ancestor rows
  Adapter-->>Service: [task:42, project:3, $global]
  Service->>Service: RBAC votes at every node, owner read from task.owner_id
  Service-->>App: Decision, or AccessDenied
```

1. `OrmResourceAdapter` accepts any instance of a registered model and names it `task:<primary key>`.
2. It reads the row's ancestors from `authz_resource_ancestor`. A role held at `project:3` reaches `task:42` through that path.
3. A grant limited to `owner` reads the `@Owner` column of the row you passed. With a bare ref instead of the row, the answer stays conditional: `allowed` is true with a residual.
4. `assert()` throws `AccessDenied` (403 on a route); `can()` returns a boolean, `check()` the whole `Decision`.

`Task.getOrFail(id)` is a load by primary key, so the runtime guard lets it through without `.accessible()`. Details: [Single-object checks](../05-single-object-checks.md), [The runtime guard](../07-runtime-guard.md#single-object-loads).

## Variations

- **Many rows at once.** `Task.destroy().whereIn('id', ids).accessible('task:delete')` deletes only the listed rows the caller may delete and leaves the rest without an error. When the caller must hear which rows were refused, answer them first with `authz().checkAll()` ([Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md)).
- **Writable fields.** Declare `task:update` with `fields: true`, and the decision's `fields.write` says which body fields the caller may set ([Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md)).
- **Move many rows.** `reparent(Task, ids, projectId)` moves them in one statement; check the new parent first ([Move, delete and import rows without breaking access](05-move-delete-and-import-rows.md)).
- **A relation list's `sync()`.** Mark the statements `sync()` builds: `post.Comments.sync(function () { this.accessible('comment:delete'); })`. A row it must remove that the caller may not delete rejects the whole `sync()` ([The runtime guard](../07-runtime-guard.md#a-relation-lists-sync)).

## Pitfalls

- **A check with a ref says yes to an owner grant.** `assert(me, 'task:update', { type: 'task', id })` passes for a member who does not own the task: the answer is a conditional allow. Pass the loaded row.
- **`.accessible()` on one row hides the reason.** `Task.where('id', id).accessible('task:update').first()` returns nothing for a forbidden row, so the caller sees "not found" instead of a 403.
- **No check runs on insert or on a move by itself.** The ORM only keeps the ancestor table right after the write. Check the parent before `create()` and before you write a `@Parent` column.
- **Updates and deletes you build yourself are not guarded.** The runtime guard flags unmarked selects; `Task.update(...)` and `Task.destroy()` with a where run unfiltered unless you add `.accessible()`.

## See also

- [Single-object checks](../05-single-object-checks.md)
- [Checking permissions](../../authz/03-checking-permissions.md) in the authz guide
- [Protecting routes](../../authz-http/01-protecting-routes.md) in authz-http
- [Run writes in a transaction](../../orm/recipes/04-run-writes-in-a-transaction.md) in the ORM recipes
