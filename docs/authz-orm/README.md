# `@spinajs/authz-orm`

The ORM adapter of SpinaJS authorization. It turns ORM models into authz resources, keeps their ancestors in a closure table, checks single rows, filters lists through the query builders, and ships database stores for the audit trail and scope attributes.

It does **not** rewrite queries on its own: a single row is checked before access, and a list asks for filtering with `.accessible()`. It does **not** filter `populate()`, joins or sub-queries that carry no mark of their own ([Sub-queries](01-access-lists.md#sub-queries)), authorize a create or a move, or track writes made outside the ORM.

## Install

```sh
npm install @spinajs/authz-orm
```

```ts
import '@spinajs/authz-orm';
```

The import registers `OrmResourceAdapter`, `AuthzOrmContributor`, the write observers (`AncestorObserver`, `ColumnChangeObserver`, `ResourceHistoryGuard`, each registered for the writes of `@AccessResource` models only), the query middlewares (`AccessGuardMiddleware`, `AccessListMiddleware`, `PastModelResourceWriteGuard`), the compilers of `relation.owner`, `relation.self` and `relation.column`, the `.accessible()` family on the query builders, `DbChangeLog` as the `ChangeLog`, `IRPolicyHashSource` as the `PolicyHashSource`, `AuthzRlsSessionSettings`, the `AssertionWriteGuard` policy-write guard and the config schemas `authz.orm`, `authz.changelog` and `authz.verify`. Its package config maps `db.Aliases.authz` to `default` and adds its commands to `system.dirs.cli`: `authz:ancestors-verify`, `authz:ancestors-rebuild`, `authz:audit-unattended`, `authz:compile` and `authz:rls`.

| Entry point | Holds |
| --- | --- |
| `@spinajs/authz-orm` | The decorators, the adapter, the list helpers, the ancestor functions, the plan contract and the scope attribute store. |
| `@spinajs/authz-orm/plan` | `PlanTermCompiler`, `PlanRow` and the relation ops; loads nothing else of the adapter. |
| `@spinajs/authz-orm/audit` | `DbDecisionAudit`, `DbDecisionLog`, `DbDecisionLogReader`, their models and the `authz_audit` and `authz_decision_log` migrations. |
| `@spinajs/authz-orm/scope-attributes` | `DbScopeAttributeStore`, its records and migration. |
| `@spinajs/authz-orm/changelog` | `DbChangeLog`, its records, the coverage functions, `pruneChangeLog()` and the policy version functions. |
| `@spinajs/authz-orm/scheduler` | `ChangeLogRetentionTask`, the daily job that prunes `authz_change_log` ([Retention](09-policy-versions.md#retention-of-the-changelog)). Import it to schedule the job. |
| `@spinajs/authz-orm/entries` | `entryOf`, `classesOf`, `registeredTypes` and `typesAbove`, without what the main entry registers. |
| `@spinajs/authz-orm/records` | `recordDriver`, `requireTransaction`, `requireConnection` and `selectFrom`: the record helpers that turn the ORM's connection errors into `AuthzConfigError` naming `db.Aliases.authz`; loads only `@spinajs/authz` and `@spinajs/orm`. |

## Features

| Feature | What it does |
| --- | --- |
| [Access lists](01-access-lists.md) | `.accessible()`, `.within()` and `.withAccess()` turn an access plan into where conditions of the query builder. |
| [Plan term compilers](02-plan-term-compilers.md) | `PlanTermCompiler` in `@spinajs/authz-orm/plan`: the extension point that compiles each plan term onto a where group. |
| [The `authz` connection and records](03-authz-connection-and-records.md) | The ancestor and scope attribute tables on the alias `db.Aliases.authz`, and `DbScopeAttributeStore`. |
| [Declaring access resources](04-access-resources.md) | `@AccessResource`, `@Parent`, `@Owner`, `@Self`, `@Relation` and `registerAccessResource()`: which models are resources and how they relate, and the `authz:rls` row level security migration. |
| [Single-object checks](05-single-object-checks.md) | `OrmResourceAdapter`: refs, ancestors, row loads and the `owner`, `self` and `@Relation` relations for `assert()` and `@Access`. |
| [The ancestor table](06-ancestor-table.md) | `AncestorObserver`, `reparent()` and the `authz:ancestors-verify` / `authz:ancestors-rebuild` commands keep the closure table right. |
| [The runtime guard](07-runtime-guard.md) | `AccessGuardMiddleware` flags a multi-row select of a resource without `.accessible()`, `.unscoped()` or `SYSTEM`. |
| [Database audit](08-database-audit.md) | `DbDecisionAudit` writes the audit trail to `authz_audit`. |
| [Policy versions](09-policy-versions.md) | The policy hash decision records cite, its `authz_policy_version` row, `authz.changelog.policyVersion` and `spinajs authz:compile`. |
| [The admin-write guard](../authz-verify/05-admin-write-guard.md) | `AssertionWriteGuard` and `authz.verify.*` (`guardAdminWrites`, `assertions`, `onUndecided`, `bound`, `timeoutMs`): admin batches that change the policy are judged against the app's assertions before they are applied. Needs the optional peer `@spinajs/authz-verify`. |
| [Decision replay](10-decision-replay.md) | `spinajs authz:replay` and the `DecisionReplay` of `@spinajs/authz-replay`: a logged decision replayed at its instant, `faithful`, `divergent` or `unreplayable`. |

New to the package: read [Declaring access resources](04-access-resources.md), then [Single-object checks](05-single-object-checks.md) and [Access lists](01-access-lists.md).

## Recipes

Step-by-step solutions for common tasks, from filtered lists to grants on a resource tree: see [authz-orm recipes](recipes/README.md).

## How it fits together

### A check on one row

A route guarded by `@Access('task:update', { resource: fromModel(Task, 'task') })`, or a service calling `authz().assert(me, 'task:update', task)`:

```mermaid
sequenceDiagram
  participant Route as Route or service
  participant Service as AuthzService (authz)
  participant Adapter as OrmResourceAdapter
  participant DB as authz connection
  participant Models as RBAC / ABAC models
  Route->>Service: assert(me, 'task:update', task)
  Service->>Adapter: refOf(task)
  Adapter-->>Service: task:42
  Service->>Adapter: ancestors(task:42)
  Adapter->>DB: row exists? then authz_resource_ancestor rows
  Adapter-->>Service: [task:42, project:3, org:1, $global]
  Service->>Models: vote at every ancestor
  Models->>Adapter: owner / self relation, read from the row
  Models-->>Service: permit or deny
  Service-->>Route: Decision, or AccessDenied (403)
```

1. `OrmResourceAdapter.refOf()` names the row from `@AccessResource` and the primary key.
2. `ancestors()` reads the closure table that `AncestorObserver` keeps current.
3. The models vote; a grant on `project:3` reaches `task:42` through its ancestors. Detail: [Single-object checks](05-single-object-checks.md).

### A list query

`Task.where('status', 'open').accessible('task:read')`, with `task:read` declared `list: true`:

```mermaid
sequenceDiagram
  participant App
  participant Guard as AccessGuardMiddleware (95)
  participant List as AccessListMiddleware (100)
  participant Service as AuthzService (authz)
  participant Terms as PlanTermCompilers
  participant DB as Database
  App->>Guard: await the builder
  Guard-->>App: marked .accessible(): passes
  App->>List: beforeQueryExecution
  List->>Service: accessPlan(me, 'task:read', 'task')
  Service-->>List: { permit, deny, within } from each model's listPlan
  List->>Terms: rbac.assignment, relation.owner, ... per term
  Terms-->>List: where groups
  List->>DB: (caller's where) AND (permit) AND NOT (deny)
  DB-->>App: only the rows a check of each would allow
```

1. `AccessGuardMiddleware` lets the query through because it is marked ([The runtime guard](07-runtime-guard.md)).
2. `AccessListMiddleware` asks for the access plan; a plan with no permit is a 403, never an empty list ([Access lists](01-access-lists.md)).
3. Each plan term goes through the `PlanTermCompiler` of its op: authz-rbac's `rbac.assignment` adds an `EXISTS` over `authz_assignment` and `authz_resource_ancestor` ([Plan term compilers](02-plan-term-compilers.md)).

## Quick start

Protect a `Task` model: declare it, mark its list permission `list: true`, then check rows and filter lists.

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

  public status!: string;
}

// config: authz: { permissions: { 'task:read': { list: true } } }

export async function openTasks() {
  return await Task.where('status', 'open').accessible('task:read');
}

export async function closeTask(id: number) {
  const task = await Task.getOrFail(id);
  await authz().assert(currentPrincipal(), 'task:update', task);
  task.status = 'closed';
  await task.update();
}
```

The full checklist is in [Declaring access resources](04-access-resources.md#protect-a-new-model).

## Related packages

- [`@spinajs/authz`](../authz/README.md): the engine, `authz()`, access plans, `list: true`, boot rule 12 and `AuthzAdmin`.
- [`@spinajs/authz-rbac`](../authz-rbac/README.md): the RBAC model; registers the `rbac.assignment` plan term and stores assignments on the same `authz` connection.
- [`@spinajs/authz-abac`](../authz-abac/README.md): the ABAC model; its policies vote on the same rows and pass `env` facts from `.accessible(perm, { env })`.
- [`@spinajs/eslint-plugin-authz`](../eslint-plugin-authz/README.md): `@spinajs/authz/require-accessible` flags at edit time what the runtime guard flags at run time.
- [`@spinajs/orm`](../orm/README.md): the query builders, query middlewares, `db.Aliases` and transactions this package builds on.
- [`@spinajs/cli`](../cli/README.md): runs the `authz:ancestors-*`, `authz:audit-unattended`, `authz:compile` and `authz:rls` commands.
