# Fix what the authz rules report

Each rule of `@spinajs/eslint-plugin-authz` points at one kind of authorization hole: a list query that returns every row, or an entry point that any caller can reach. This recipe shows code each rule reports, the message it prints and the fix.

## When to use

- Lint reports an `@spinajs/authz/...` error and you want the right fix, not a disable comment.
- You review a pull request and want to know which patterns the rules let through.

## What you need

- Packages: `@spinajs/eslint-plugin-authz`, set up as in [Add the authz rules to your ESLint config](01-add-the-rules-to-your-eslint-config.md)
- The packages whose decorators you use: `@spinajs/authz-orm`, `@spinajs/authz-http`, `@spinajs/http-socket`, `@spinajs/queue` with `@spinajs/authz-queue`

## Steps

1. **Scope every list query (`require-accessible`).** `@spinajs/authz-orm` never filters a query on its own: a select without `.accessible()` returns every matching row.

```ts
// Fails lint: @spinajs/authz/require-accessible
// "Task is an @AccessResource model: this query reaches await without .accessible(permission), .unscoped(reason) or an enclosing runAs(SYSTEM, reason)."
const open = await Task.where('status', 'open');

// Fails lint: "Task.count() reads more than one primary key of an @AccessResource model with nothing to scope: ..."
const total = await Task.count();
```

Pick the fix by whose rows the query should return:

| The rows of | Fix |
| --- | --- |
| The caller's grants | `.accessible(permission)` on the builder |
| No user: a job, a script, a migration | Run the query inside `authz().runAs(SYSTEM, reason, fn)` |
| Every row, on purpose (an export behind a checked route) | `.unscoped(reason)` on the builder |

```ts sample
import { AccessResource } from '@spinajs/authz-orm';
import { SYSTEM, authz } from '@spinajs/authz';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('task')
@Model('tasks')
export class Task extends ModelBase<Task> {
  @Primary()
  public id!: number;

  public status!: string;
}

// The access plan of 'task:read' decides which rows the caller gets
export async function openTasks() {
  return await Task.where('status', 'open').accessible('task:read');
}

// A count for a nightly report: no user, so it runs as SYSTEM and the reason is audited
export async function countAllTasks() {
  return await authz().runAs(SYSTEM, 'nightly report', () => Task.count());
}

// Every row is the intended answer; audited with the reason when authz.audit.unscoped is on
export async function exportAllTasks() {
  return await Task.query().unscoped('accounting export').all();
}

// One primary key: a single-object load, which the route's check-before covers
export async function taskById(id: number) {
  return await Task.where('id', id).first();
}
```

2. **Guard every http route (`require-access`).** A route with no guard runs for every caller, anonymous ones included.

```ts
// Fails lint: @spinajs/authz/require-access
// "InvoicesController.list is a route with no @Access, @Policy, @AllowAnonymous or @Public on it or on its class."
@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Get('/')
  public list() {
    return new Ok([]);
  }
}
```

Put `@Access` on the class to guard every route, narrow single routes with their own `@Access`, and mark open routes as open on purpose.

```ts sample
import { Access, fromParam } from '@spinajs/authz-http';
import { BaseController, BasePath, Get, Ok, Param, Post, Public } from '@spinajs/http';

@BasePath('invoices')
@Access('invoice:read')
export class InvoicesController extends BaseController {
  @Get('/')
  public list() {
    return new Ok([]);
  }

  @Post(':id/approve')
  @Access('invoice:approve', { resource: fromParam('id', 'invoice') })
  public approve(@Param() id: string) {
    return new Ok({ id, approved: true });
  }
}

@BasePath('health')
export class HealthController extends BaseController {
  @Get('/')
  @Public('load balancer probe')
  public ping() {
    return new Ok({ ok: true });
  }
}
```

3. **Take validated input, not the raw request (`no-raw-request`, opt-in).** Route arguments are validated against their schema before the action runs; `@Req()` skips that.

```ts
// Fails lint: @spinajs/authz/no-raw-request
// "CommentsController.add takes the raw request through @Req(): declare its inputs with @Body, @Query, @Param, @Header, @Cookie or a typed arg decorator."
@Post('/')
@Access('comment:create')
public add(@Req() req: Request) {
  return new Ok({ text: req.body.text });
}
```

```ts sample
import { Access } from '@spinajs/authz-http';
import { BaseController, BasePath, Body, Ok, Post } from '@spinajs/http';

@BasePath('comments')
export class CommentsController extends BaseController {
  @Post('/')
  @Access('comment:create')
  public add(@Body() text: string) {
    return new Ok({ text });
  }
}
```

4. **Guard every socket command and event (`require-socket-access`).** The socket server already refuses an unguarded handler with `no_policy` under `http.socket.access.default: 'deny'`; the rule tells you before a client gets `forbidden`.

```ts
// Fails lint: @spinajs/authz/require-socket-access
// "DocsSocket.list is a socket command with no @SocketAccess or @SocketPolicy on it or on its class: the server denies it (no_policy)."
@SocketController('docs')
export class DocsSocket extends BaseSocketController {
  @Command('list')
  public async list() {
    return [];
  }
}
```

```ts sample
import { BaseSocketController, Command, Payload, SocketAccess, SocketController, fromPayload } from '@spinajs/http-socket';

@SocketController('docs')
@SocketAccess('doc:list')
export class DocsSocket extends BaseSocketController {
  @Command('list')
  public async list() {
    return [];
  }

  @Command('get', { schema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } })
  @SocketAccess('doc:read', { resource: fromPayload('id', 'doc') })
  public async get(@Payload() req: { id: string }) {
    return { id: req.id };
  }
}
```

5. **Declare what each queue job needs (`require-handler-access`, a warning).** A job either names the permissions its principal must hold, or says why it runs as `SYSTEM`. `runAs: 'system'` alone does not count.

```ts
// Fails lint (warning): @spinajs/authz/require-handler-access
// "ExportInvoices is a queue job with no @Job({ access }) and no @SystemTask(reason)."
@Job({ runAs: 'initiator' })
export class ExportInvoices extends QueueJob { /* ... */ }

// "PurgeSessions runs as SYSTEM with no access: runAs: 'system' needs @SystemTask(reason)."
@Job({ runAs: 'system' })
export class PurgeSessions extends QueueJob { /* ... */ }
```

```ts sample
import '@spinajs/authz-queue';
import { Job, QueueJob, SystemTask } from '@spinajs/queue';

// Checked before execute(): the user who emitted the job must hold invoice:export on the customer
@Job({ runAs: 'initiator', access: 'invoice:export', resource: (job: ExportInvoices) => ({ type: 'customer', id: job.CustomerId }) })
export class ExportInvoices extends QueueJob {
  public CustomerId!: string;

  public async execute() {
    return { file: `exports/invoices-${this.CustomerId}.csv` };
  }
}

@SystemTask('deletes expired sessions of every user')
@Job({ runAs: 'system' })
export class PurgeSessions extends QueueJob {
  public async execute() {
    return { purged: true };
  }
}
```

## How it works

- `require-accessible` resolves the model through the type checker, so an import alias, `models.Task` and a subclass of an access resource are all checked. It follows one builder chain to the first executing member (`first`, `all`, `paginate`, `await` and others) and wants `.accessible(` or `.unscoped(` before it. Single-object loads (`get(id)`, `findOrFail([id])`, `where('<primary key>', id)`) pass. Full member lists: [The `require-accessible` rule](../02-require-accessible.md#what-it-reports).
- `require-access`, `require-socket-access` and `require-handler-access` read the syntax tree only. They match decorators by name: `@Get`, `@Get(...)` and `@ns.Get(...)` all count.
- A guard on the class covers every route or handler in it. A guard on a base class does not: the rule sees one class at a time.
- `no-raw-request` treats a class as a controller when it extends a class whose name ends in `Controller`, or has a route method. It also reports `bodyField()` calls anywhere in such a class. Details: [The `no-raw-request` rule](../05-no-raw-request.md).

## Pitfalls

- **`runAs` of a user exempts nothing.** Only `runAs(SYSTEM, ...)` with the identifier `SYSTEM` (or `x.SYSTEM`) and an inline callback silences `require-accessible`. Inside `runAs(user, ...)` the queries still need `.accessible()`.
- **`.accessible()` after the executing member is too late.** `Task.where('a', 1).first().then(...)` is reported at `.first()`.
- **Some leaks are invisible to the rule.** A builder kept in a variable, returned unexecuted, or passed to `Promise.all` is not reported. Keep the run-time guard on in tests (`APP_ENV=test`): it throws `AuthzConfigError` on those ([What it misses](../02-require-accessible.md#what-it-misses)).
- **Writes are not checked.** `create`, `update` and `destroy` need their own `authz().assert(...)` or route `@Access`.
- **`@Unscoped` is no route guard.** It needs an `@Access` on the route or its class, and `require-access` still reports a route that has only `@Unscoped`.

## See also

- [The `require-access` rule](../04-require-access.md)
- [Protecting routes](../../authz-http/01-protecting-routes.md) in authz-http
- [Run code without a signed-in user](../../authz/recipes/03-run-code-without-a-user.md) in authz recipes
- [Tune a rule or suppress one finding](03-tune-or-suppress-a-rule.md)
