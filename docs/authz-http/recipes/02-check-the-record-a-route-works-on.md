# Check the record a route works on

`@Access('task:update')` alone asks "may this caller update some task". A route that works on task 42 must ask about task 42: point `@Access` at the record with a resource extractor, and roles held on its project and owner-only grants apply to that one record before the action runs.

## When to use

- A route reads, changes or deletes one record named in the URL.
- A route creates a record inside a parent named in the body (a task in a project).
- Grants depend on the record: "members edit the tasks they own", "the project lead edits every task of the project".

## What you need

- Packages: `@spinajs/authz-http`, `@spinajs/authz-orm`, `@spinajs/authz-rbac`, `@spinajs/orm`, `@spinajs/http`
- The ORM models declared with `@AccessResource` and the `authz_resource_ancestor` table, so a role on a project reaches its tasks ([Declaring access resources](../../authz-orm/04-access-resources.md), [The ancestor table](../../authz-orm/06-ancestor-table.md)).
- Roles assigned at project scope ([Assigning roles](../../authz-rbac/04-assigning-roles.md)).

## Steps

1. Declare the permissions and the roles. A member may update only the tasks they own; a lead may update and delete every task of the project the role is assigned on.

```ts
// config/authz.ts
export default {
  authz: {
    permissions: {
      'task:read': {},
      'task:update': {},
      'task:delete': {},
      'project:add-task': {},
    },
    models: ['RbacModel'],
    rbac: {
      roles: {
        'project.member': {
          scopeTypes: ['project'],
          grants: ['task:read', 'project:add-task', { permission: 'task:update', relation: 'owner' }],
        },
        'project.lead': {
          extends: ['project.member'],
          scopeTypes: ['project'],
          grants: ['task:update', 'task:delete'],
        },
      },
    },
  },
};
```

2. Declare the models. `@Parent('project')` places each task below its project, and `@Owner()` gives the `owner` relation the member grant names.

3. Give each route the extractor of the record it works on: `fromModel` or `fromParam` for the URL, `fromBody` for a parent named in the body.

```ts sample
import { Access, fromBody, fromModel, fromParam } from '@spinajs/authz-http';
import { AccessResource, Owner, Parent } from '@spinajs/authz-orm';
import { BaseController, BasePath, Body, Created, Del, Get, Ok, Param, Patch, Post } from '@spinajs/http';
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
}

class NewTaskDto {
  public projectId!: number;
  public title!: string;

  constructor(data: Partial<NewTaskDto>) {
    Object.assign(this, data);
  }
}

class TaskChangesDto {
  public title?: string;
  public status?: string;

  constructor(data: Partial<TaskChangesDto>) {
    Object.assign(this, data);
  }
}

@BasePath('tasks')
export class TasksController extends BaseController {
  @Get(':id')
  @Access('task:read', { resource: fromModel(Task, 'id') })
  public async get(@Param() id: number) {
    return new Ok(await Task.where('id', id).firstOrFail());
  }

  // A member passes only for a task they own; the policy settles that on the row.
  @Patch(':id')
  @Access('task:update', { resource: fromModel(Task, 'id') })
  public async update(@Param() id: number, @Body() changes: TaskChangesDto) {
    await Task.update({ ...changes }).where('id', id);
    return new Ok({ id, ...changes });
  }

  @Del(':id')
  @Access('task:delete', { resource: fromParam('id', 'task') })
  public async remove(@Param() id: number) {
    await Task.destroy(id);
    return new Ok({ id });
  }

  // The check runs on the project named in the body, before the task exists.
  @Post('/')
  @Access('project:add-task', { resource: fromBody('projectId', 'project') })
  public async create(@Body() task: NewTaskDto) {
    const created = new Task({ project_id: task.projectId, title: task.title, status: 'open' });
    await created.insert();
    return new Created(created);
  }
}
```

4. Try it as a member of project 3 who owns task 41 but not task 42, with the session cookie in `session.txt`:

```sh
curl -b session.txt -X PATCH --json '{"status":"done"}' localhost:3000/tasks/41   # 200
curl -b session.txt -X PATCH --json '{"status":"done"}' localhost:3000/tasks/42   # 403: not the owner
curl -b session.txt -X DELETE localhost:3000/tasks/41                              # 403: members do not delete
curl -b session.txt --json '{"projectId":5,"title":"x"}' localhost:3000/tasks      # 403: no role on project 5
```

## How it works

```mermaid
sequenceDiagram
  participant C as Client
  participant AP as AccessPolicy
  participant AZ as AuthzService
  participant AD as OrmResourceAdapter
  participant A as Action
  C->>AP: PATCH /tasks/42
  AP->>AD: refOf(unloaded Task 42)
  AD-->>AP: task:42
  AP->>AZ: check(caller, task:update, task:42)
  AZ->>AD: ancestors(task:42)
  AD-->>AZ: task:42, project:3, $global
  AZ-->>AP: allow, or allow if owner, or deny
  AP->>AD: load(task:42) when the allow still depends on the row
  AP->>AZ: check again with the row
  AP-->>C: 403 problem document on a deny
  AP->>A: run the action
```

- `fromModel(Task, 'id')` hands the policy an unloaded `Task` holding only the URL id; the domain's `ResourceAdapter` turns it into `task:42`. `fromParam('id', 'task')` builds the same ref without the model.
- The engine reads the ancestors of `task:42`, so an assignment on `project:3` covers it. A row that does not exist has no ancestors and denies with `unknown_resource`.
- A grant that depends on the row (`relation: 'owner'`, an ABAC condition on `resource.*`) is settled on the row before the action runs. With the default `conditional: 'load'`, an answer still conditional after the check makes the policy load the row through the adapter and check again with it.

Details: [Resource extractors](../02-resource-extractors.md), [Conditional allows](../01-protecting-routes.md#conditional-allows).

## Variations

- **Any of several permissions.** `@Access(['task:update', 'task:triage'], { resource: fromModel(Task, 'id') })` passes on the first allow. With `fromParam`, `fromBody`, `fromQuery` or `typedExtractor`, all of them must apply to the extractor's type, or the boot fails; `fromModel` declares no type, so the boot checks only that they are declared.
- **A rule for the whole controller.** A class `@Access('project:read', ...)` guards every route; a route `@Access` adds its own check (AND).
- **A resource the request names elsewhere.** Wrap your own function in `typedExtractor('workspace', req => ...)`, so the boot and OpenAPI know its type ([Custom extractor](../02-resource-extractors.md#custom-extractor-the-workspace-from-a-header)).
- **A create at the top level.** Return `GLOBAL` from `@spinajs/authz` in a custom extractor when there is no parent to check.
- **Apply the condition in the statement.** `conditional: 'action'` skips the row load and leaves the residual in `req.storage.AuthzDecision`. Use it only when the action applies it itself, for example an update marked with `.accessible()`, which needs the permission declared with `list: true`:

  ```ts
  @Patch(':id/close')
  @Access('task:update', { resource: fromParam('id', 'task'), conditional: 'action' })
  public async close(@Param() id: number) {
    await Task.update({ status: 'done' }).where('id', id).accessible('task:update');
    return new Ok({ id });
  }
  ```

  The statement changes no row the caller may not update.
- **Another rule next to the permission.** Office hours, a feature flag or a network check go in `also: [MyPolicy]`, in the same AND group ([Protecting routes](../01-protecting-routes.md#also-a-policy-in-the-access-group)); a separate `@Policy` would be an alternative ([Guard routes with policies](../../http/recipes/03-guard-routes-with-policies-and-middlewares.md)).

## Pitfalls

- **A type-level check opens every id.** Without `resource`, an owner-only grant answers "yes, for some rows" and the route runs for any id. Every route that takes an id needs an extractor.
- **A missing record answers 403, not 404.** The check runs before the action and denies with reason `unknown_resource`; the action's own 404 never runs for it.
- **The policy's row is not handed to the action.** The policy loads it as `SYSTEM` only to settle the grant; load it again in the action.
- **The extractor's type must fit the permission.** `@Access('task:update', { resource: fromParam('id', 'project') })` fails the boot: `task:update` is not checked on projects.
- **The extractor's parameter name must match the route.** `fromModel(Task, 'taskId')` on `:id` answers 400 for every request.

## See also

- [Resource extractors](../02-resource-extractors.md)
- [Protecting routes](../01-protecting-routes.md)
- [Single-object checks](../../authz-orm/05-single-object-checks.md) in authz-orm
- [Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md) in authz
- [List only the rows the caller may see](03-list-only-what-the-caller-may-see.md)
