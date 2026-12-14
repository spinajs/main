# Resolve ids in a request body to rows

A create request often names other records: "a task in project 7, assigned to user `3f2a...`". Each reference needs a lookup and a 404 when it does not exist. Mark those DTO fields with `@Relation()` and the handler receives the loaded models instead of the ids.

## When to use

- A body refers to existing rows by primary key or by a public identifier such as a uuid.
- An unknown reference must answer 404 before the handler runs.

## What you need

- Packages: `@spinajs/orm-http`, `@spinajs/orm`, `@spinajs/http`, `@spinajs/validation`
- A `@Schema` on the DTO: `@Relation()` refuses a DTO without one.
- App setup as in [Build create, read, update and delete routes for a model](01-build-crud-routes-for-a-model.md).

## Steps

1. Declare the referenced models and the DTO. The schema describes the wire format (an integer, a uuid string) and decides which references are required; `@Relation()` says what each one resolves to.

2. Take the DTO with `@Body()`. By the time the handler runs, `project` is a `Project` row and `assignee` a `User` row or absent.

```ts sample
import { BaseController, BasePath, Body, Created, Post } from '@spinajs/http';
import { Connection, Model, ModelBase, Primary, SoftDelete } from '@spinajs/orm';
import { Relation } from '@spinajs/orm-http';
import { Schema } from '@spinajs/validation';
import { DateTime } from 'luxon';

@Connection('default')
@Model('projects')
export class Project extends ModelBase<Project> {
  @Primary()
  public Id: number;

  public Name: string;

  @SoftDelete()
  public DeletedAt: DateTime;
}

@Connection('default')
@Model('users')
export class User extends ModelBase<User> {
  @Primary()
  public Id: number;

  public Uuid: string;
}

@Connection('default')
@Model('tasks')
export class Task extends ModelBase<Task> {
  @Primary()
  public Id: number;

  public Title: string;

  public project_id: number;

  public assignee_id: number | null;
}

@Schema({
  type: 'object',
  properties: {
    Title: { type: 'string', minLength: 1, maxLength: 200 },
    project: { type: 'integer' },
    assignee: { type: 'string', format: 'uuid' },
  },
  required: ['Title', 'project'],
  additionalProperties: false,
})
export class NewTask {
  public Title: string;

  /** Sent as the project id. */
  @Relation(() => Project)
  public project: Project;

  /** Sent as the user's Uuid; optional. */
  @Relation(() => User, { by: 'Uuid' })
  public assignee?: User;

  constructor(data: Partial<NewTask>) {
    Object.assign(this, data);
  }
}

@BasePath('tasks')
export class TasksController extends BaseController {
  /** POST /tasks  { "Title": "Write release notes", "project": 7, "assignee": "3f2a..." } */
  @Post()
  public async create(@Body() task: NewTask) {
    const row = new Task({ Title: task.Title });
    row.project_id = task.project.Id;
    row.assignee_id = task.assignee?.Id ?? null;
    await row.insert();

    return new Created({ Id: row.Id, Project: task.project.Name });
  }
}
```

3. Try it:

```sh
curl -X POST localhost:3000/tasks -H 'content-type: application/json' -d '{"Title":"Release notes","project":7}'
# 201
curl -X POST localhost:3000/tasks -H 'content-type: application/json' -d '{"Title":"Release notes","project":999}'
# 404: Project referenced by 'project' not found
curl -X POST localhost:3000/tasks -H 'content-type: application/json' -d '{"Title":"Release notes"}'
# 400: the schema requires project, no query runs
```

## How it works

```mermaid
sequenceDiagram
  participant Arg as FromBody
  participant Val as DataValidator
  participant Hyd as RelationResolverHydrator
  participant DB
  Arg->>Val: validate the body against the NewTask schema
  Arg->>Hyd: hydrate(body)
  Hyd->>Hyd: new NewTask(body)
  par one query per present field
    Hyd->>DB: Project.where(Id = 7).firstOrThrow()
    Hyd->>DB: User.where(Uuid = 3f2a...).firstOrThrow()
  end
  Hyd-->>Arg: NewTask with the models in place
```

- `@Relation()` stores the field, its target and `by` on the DTO, and makes `RelationResolverHydrator` the DTO's hydrator.
- The body is validated first, so a required reference that is missing answers 400 without a query. An absent or `null` field is skipped by the resolver.
- Each present field is looked up with `Target.where({ [by or primary key]: value })` and replaced with the row. A miss throws `OrmNotFoundException`, which answers 404.
- The lookup is an ordinary model query, so the target's scopes apply: a soft-deleted `Project` is not found, and answers 404 like a missing one.

Details: [DTO relations](../04-dto-relations.md).

## Variations

- **Read the id before hydration too.** Type the field `number | Project` when other code reads the DTO before the resolver runs.
- **Several DTOs, one set of relations.** A subclass inherits the parent's `@Relation` fields; give it its own `@Schema` to make a reference required only there.
- **Reject some rows.** Replace `RelationResolverHydrator` through DI to refuse, for example, archived projects: see [RelationResolverHydrator: reject archived references](../08-custom-route-args-and-hydrators.md#relationresolverhydrator-reject-archived-references).
- **A reference in the url instead.** Use `@FromModel()`: [Build create, read, update and delete routes for a model](01-build-crud-routes-for-a-model.md).

## Pitfalls

- A DTO with `@Relation()` and no `@Schema` throws `InvalidOperation` (500) on the first request: a developer error, not a client one.
- A target with a composite primary key needs `by`; without it the request fails with `InvalidOperation`.
- `@Hydrator()` on a DTO that uses `@Relation()` is ignored. Replace the resolver through DI instead.
- The schema validates the incoming id, not the row. Put `required` in the schema; the resolver never makes a field required.
- Use `by: 'Uuid'` for identifiers clients see, so numeric ids stay internal.

## See also

- [DTO relations](../04-dto-relations.md)
- [Not-found response](../09-not-found-response.md)
- [Custom route arguments and hydrators](../08-custom-route-args-and-hydrators.md)
- [Validation](../../validation/README.md)
