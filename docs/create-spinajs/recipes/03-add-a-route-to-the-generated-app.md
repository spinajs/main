# Add a route and its test to the generated app

Take the application `create-spinajs` wrote one step further: add a route, cover it with a test, let the build, doctor and test loop check it, and start it the way production does. At the end you know the loop every change in a SpinaJS app goes through, and which recipes to read next.

## When to use

- You just created an app with the `api` template and want to change it without breaking the checks.
- You want to see what `spinajs build` and `spinajs doctor` catch before a test or a request does.

## What you need

- An app created from the `api` template: [Create a new API project](01-create-an-api-project.md), with its dependencies installed.
- The packages are already in its `package.json`: `@spinajs/http` for controllers, `@spinajs/testing` and mocha for the suites, `@spinajs/cli` and `@spinajs/compiler` for `build` and `doctor`.

## Steps

1. Add `GET /todos/:id` to `src/controllers/TodoController.ts`. `@Param()` takes `id` from the path and converts it to the parameter's type; `NotFound` answers 404. The class keeps its `@Public` rule, which covers the new route too.

```ts
import { BaseController, BasePath, Body, Created, Get, NotFound, Ok, Param, Post, Public } from '@spinajs/http';
import { CreateTodoDto } from '../dto/CreateTodoDto.js';

interface Todo {
  id: number;
  title: string;
}

@BasePath('todos')
@Public('Starter API without authentication: replace with @Access once @spinajs/authz-http is installed')
export class TodoController extends BaseController {
  private readonly todos: Todo[] = [];

  @Get('/')
  public list() {
    return new Ok(this.todos);
  }

  @Get(':id')
  public get(@Param() id: number) {
    const todo = this.todos.find((t) => t.id === id);
    return todo ? new Ok(todo) : new NotFound({ message: `todo ${id} not found` });
  }

  @Post('/')
  public create(@Body() dto: CreateTodoDto) {
    const todo = { id: this.todos.length + 1, title: dto.title };
    this.todos.push(todo);
    return new Created(todo);
  }
}
```

2. Add the tests to `test/todos.test.ts`, inside its `describe`. The suite already boots a fresh app per test with `useTestApp` and starts the server on a free port through `startServer()`; `base` and `post` are defined at the top of the file.

```ts
  it('reads a todo by id', async () => {
    await post(`${base}/todos`, { title: 'Ship the read route' });

    const res = await fetch(`${base}/todos/1`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { id: 1, title: 'Ship the read route' });
  });

  it('answers 404 for an unknown todo', async () => {
    const res = await fetch(`${base}/todos/42`);
    assert.equal(res.status, 404);
  });
```

3. Run the loop, in this order. `build` compiles and writes `app.manifest.json`; `doctor` checks the manifest; `test` builds again, compiles `test/` and runs mocha against the compiled app.

```bash
npm run build
npm run doctor
npm run test
```

4. See what `doctor` catches. Add a controller without an access rule, build, and run `doctor`: it reports the route with rule `HTTP002` and fails, because the script runs `spinajs doctor --fail-on warning`. Every route needs `@Public`, `@Policy`, `@AllowAnonymous` or `@Access` on the route or on its controller.

```ts
import { BaseController, BasePath, Get, Ok, Public } from '@spinajs/http';

// Don't: no access rule, `npm run doctor` fails with HTTP002
@BasePath('stats')
export class StatsController extends BaseController {
  @Get('/')
  public summary() {
    return new Ok({ todos: 0 });
  }
}

// Do
@BasePath('stats')
@Public('Aggregated numbers, no personal data')
export class PublicStatsController extends BaseController {
  @Get('/')
  public summary() {
    return new Ok({ todos: 0 });
  }
}
```

5. Start the app as production does. With `SPINAJS_MANIFEST_MODE=require` the app loads only what `app.manifest.json` lists and stops at boot when the manifest is missing. A shell variable wins over `.env`.

```bash
npm run build
SPINAJS_MANIFEST_MODE=require PORT=8080 npm run start
curl http://localhost:8080/todos/1
```

## How it works

`src/config/system.ts` points `system.dirs.controllers` at `lib/controllers`, so the server loads the compiled controllers, and `system.manifest.mode` is `prefer`: the app uses `app.manifest.json` when it is there. The manifest is a snapshot of the code at the last build. That is why every script that runs the app builds first, and why a route added after the last build is not served. `spinajs doctor` reads the same manifest, so it sees every route, injection and configuration problem without starting the server. See [The `api` template](../05-api-template.md), [spinajs doctor](../../compiler/doctor.md) and [Deploying a manifest-built app](../../manifest/deploying.md).

## Pitfalls

- **Starting without a build.** `npm run start` runs `lib/index.js` as it is. Run `npm run build` (or `npm run dev`, which builds and starts) after each change.
- **Imports without `.js`.** The app compiles as `nodenext` ESM: write `'../dto/CreateTodoDto.js'`, not `'../dto/CreateTodoDto'`.
- **A controller outside `src/controllers/`.** It is not loaded. Add its compiled folder to `system.dirs.controllers` in `src/config/system.ts`.
- **Starting from another folder.** `.env` and `lib/controllers` are found from the current directory. Start the app from its root.

## See also

Where to go next, by task:

| Task | Recipe |
| --- | --- |
| A full resource with list, read, create, update and delete | [Build a validated JSON API for one resource](../../http/recipes/01-build-a-json-api.md) |
| One error shape for every route | [Return consistent API errors](../../http/recipes/02-return-consistent-errors.md) |
| Rules on request bodies, query and path values | [Validate request bodies and query strings](../../validation/recipes/02-validate-request-input.md) |
| Settings of your own, checked at boot | [Give your module a validated config section](../../configuration/recipes/01-validated-config-section.md) |
| Logs from your services | [Add logging to a service](../../log/recipes/01-add-logging-to-a-service.md) |
| A database | [Map a table to a model and query it](../../orm/recipes/01-model-a-table-and-query-it.md) |
| Signed-in users and permissions | [Sign a user in from code](../../authn/recipes/01-sign-in-from-code.md), [Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md) |
| Fakes and per-test configuration | [Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md) |
| A maintenance command | [Write your first command](../../cli/recipes/01-first-command.md) |
| CI checks and a container image | [Gate a CI pipeline on spinajs commands](../../cli/recipes/08-gate-ci.md), [Deploying a manifest-built app](../../manifest/deploying.md) |
