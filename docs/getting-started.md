# Getting started

**From an empty folder to a tested API.**

SpinaJS is a TypeScript framework for Node.js backends. `npm create spinajs` writes a small HTTP API with a health route, a todo list that validates its input, and tests. On this page you create it, run it, read its first route, check it and test it.

## Requirements

- **Node.js 22 or later.** The creator stops with a message on an older version.
- **npm, pnpm or Yarn.**
- **git**, optional. With it the app starts as a repository with a first commit.
- **Docker**, only for `--db postgres` or `--db mysql`: the app comes with a `docker-compose.yml` that starts a local database.

## Create a project

```sh
npm create spinajs@latest my-app
```

> [!NOTE]
> `create-spinajs` is first published with SpinaJS 4.0.0. Until that release is on npm, this command ends with a 404 error.

In a terminal it asks for what you did not give as a flag. Press Enter to take the value in brackets:

```text
Template (api, api-orm, full) [api]:
Package manager (npm, pnpm, yarn) [npm]:
Install dependencies now? (y/n) [y]:
Create a git repository? (y/n) [y]:
```

With `--yes` it asks nothing. The same happens without a terminal and in CI:

```sh
npm create spinajs@latest my-app -- --template api-orm --db sqlite --yes
```

npm needs the `--` before the creator's flags; `pnpm create spinajs` and `yarn create spinajs` do not. [`create-spinajs`](create-spinajs/README.md#options) lists every flag.

### Templates

| Template | What you get | Pick it when |
| --- | --- | --- |
| `api` (default) | A health route, a todo list in memory, request validation, tests | You want to try the framework, or the service has no database |
| `api-orm` | `api` with the todo list in SQLite, PostgreSQL or MySQL: a model, a migration, `migrate` scripts | You build a CRUD service |
| `full` | `api-orm` with password sign-in, database sessions, roles and a scheduled task | You need users, permissions and background work |

The rest of this page uses `api`.

## Project layout

```tree
my-app/
  src/
    config/  # settings, one object per file
    controllers/  # HTTP routes
    dto/  # request bodies
    app.ts  # boot order
    index.ts  # entry
  test/  # mocha suites
  AGENTS.md  # the rules, for coding agents
  package.json
```

[Project layout](project-layout.md) shows every file and where new code goes.

## Run it

If you answered `n` to "Install dependencies now?", run `npm install` in `my-app` first.

```sh
cd my-app
npm run dev
```

In a second terminal:

```sh
curl http://localhost:3000/health
```

It answers `{"status":"ok"}`. Set `PORT` in `.env` to use another port.

| Script | What it does |
| --- | --- |
| `npm run build` | Compiles `src/` to `lib/`, then `spinajs build` reads the source and writes `app.manifest.json`, the manifest: a list of the app's routes, schemas and services. Fails on an error or warning. |
| `npm run doctor` | Checks the manifest: routes that do not say who may call them, missing services, settings without a schema. Fails on an error or warning. |
| `npm test` | Builds, compiles `test/` and runs mocha. |
| `npm start` | Starts the server from `lib/`. Does not build. |
| `npm run dev` | Builds, then starts. Run it again after a change: it does not watch files. |

With a database, run `npm run build` and `npm run migrate` before the first `npm start`; `npm run dev` does both. For PostgreSQL and MySQL run `docker compose up -d` first.

## Your first route

Open `src/controllers/TodoController.ts`. A controller is a class in `src/controllers/`, and each decorated method is a route:

```ts title="src/controllers/TodoController.ts"
import { BaseController, BasePath, Body, Created, Get, Ok, Post, Public } from '@spinajs/http';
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

  @Post('/')
  public create(@Body() dto: CreateTodoDto) {
    const todo = { id: this.todos.length + 1, title: dto.title };
    this.todos.push(todo);
    return new Created(todo);
  }
}
```

1. `@BasePath` with `@Get` and `@Post` gives the paths `GET /todos` and `POST /todos`.
2. `@Public` is the access rule: it says who may call the route. Every route needs one: `@Public('<reason>')`, `@Access('<permission>')`, `@Policy(...)` or `@AllowAnonymous()`, on the method or on the class.
3. `@Body() dto: CreateTodoDto` takes the request body and checks it against that type.

The limits are JSDoc tags on the type. You write no schema:

```ts title="src/dto/CreateTodoDto.ts"
export class CreateTodoDto {
  /**
   * @minLength 1
   * @maxLength 200
   */
  public title: string;

  constructor(data: Partial<CreateTodoDto>) {
    Object.assign(this, data);
  }
}
```

Send a good body and a bad one:

```sh
curl -X POST http://localhost:3000/todos -H "content-type: application/json" -d '{"title":"Write docs"}'
curl -X POST http://localhost:3000/todos -H "content-type: application/json" -d '{}'
```

The first answers `201` with the todo. The second answers `400` with an `application/problem+json` body whose `errors` list names the missing field. [DTO constraints with JSDoc tags](validation/09-dto-constraints-jsdoc.md) lists the tags.

Now make a change yourself: [Add a route and its test](create-spinajs/recipes/03-add-a-route-to-the-generated-app.md) adds `GET /todos/:id` to this controller.

## Build the manifest and check it

```sh
npm run build
npm run doctor
```

`build` writes `app.manifest.json`: the routes, the schemas of the request bodies and the services of your app. The app boots from this list. `doctor` reads it and reports what would otherwise fail at run time. Remove `@Public` from the controller, build again, and it reports [HTTP002](compiler/diagnostics/HTTP002.md), a route without an access rule.

> [!WARNING]
> The manifest is a snapshot of the code. A controller, route or request type you add after the last build is not used. Build before you start or test the app.

`src/config/system.ts` sets the manifest mode to `prefer`: without a manifest the app scans its folders, and request bodies are not checked against their types. In production use `require`, which stops the start when the manifest is missing. [Decorators and the manifest](core-concepts.md#decorators-and-the-manifest) explains the modes.

## Test it

```sh
npm test
```

`useTestApp` from `@spinajs/testing` boots a fresh app for each test and disposes it afterwards. `startServer` from `test/support/app.ts` starts the server on a free port:

```ts title="test/health.test.ts"
import assert from 'node:assert/strict';
import { useTestApp } from '@spinajs/testing';
import { startServer, TestConfiguration } from './support/app.js';

describe('health', () => {
  const app = useTestApp({ configuration: TestConfiguration });

  it('answers ok', async () => {
    const base = await startServer(app());
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  });
});
```

The app now builds, passes `doctor` and has green tests. The sections below are for later.

## Add a database later

An app created from `api` gets a database by hand in the same shape `api-orm` has:

1. Install the ORM, its commands and a driver at the exact version of your other `@spinajs/*` packages (the one in `package.json`): `npm install --save-exact @spinajs/orm@<version> @spinajs/orm-cli@<version> @spinajs/cli@<version> @spinajs/orm-sqlite@<version>` (or `@spinajs/orm-postgres`, `@spinajs/orm-mysql`).
2. `src/db.ts` imports the driver:

   ```ts
   import '@spinajs/orm-sqlite';
   ```

3. `src/config/db.ts` names the connection:

   ```ts
   import { join } from 'node:path';

   export default {
     db: {
       DefaultConnection: 'default',
       Connections: [{ Name: 'default', Driver: 'orm-driver-sqlite', Filename: join(process.cwd(), 'app.sqlite') }],
     },
   };
   ```

4. Add `src/config/migrations.ts` with `export default { system: { dirs: { migrations: [join(process.cwd(), 'lib', 'migrations')] } } };` (and `import { join } from 'node:path';`). The configuration merges it with `src/config/system.ts`.
5. Add `src/config/cli.ts` with `export default { system: { cli: { imports: [join(process.cwd(), 'lib', 'app.js')] } } };` (and `import { join } from 'node:path';`). The `spinajs` bin loads only the config files; this makes `migrate-up` import the built app, and with it the driver and the models ([Running the CLI](cli/01-running-the-cli.md#configuration)).
6. Add the scripts `"migrate": "spinajs migrate-up"` and `"migrate:create": "spinajs migrate-create --dir ./src/migrations --name"` to `package.json`, then write the first migration: `npm run migrate:create -- CreateTodos`.
7. Write the model in `src/models/`, import it and `./db.js` in `src/app.ts`, and resolve `Orm` before the controllers.
8. Give the tests a database: copy `test/support/database.ts` from an `api-orm` app, spread `testDatabase` into the configuration of `test/support/app.ts`, and call `await migrateTestDatabase(app.container)` (from `@spinajs/orm/testing`) first in `startServer()`. Without it the first test that touches a model fails on a pending migration.
9. `npm run build`, then `npm run migrate`.

[ORM](orm/README.md) covers models, queries and migrations.

## Deploy

1. Check in CI: `npm ci`, then `npm test`.
2. Build for production: `APP_ENV=production npm run build`, then `npm run doctor`. Build after the tests, because `npm test` writes the manifest again.
3. Ship `lib/`, `app.manifest.json`, `package.json` and the lock file.
4. On the server install the runtime packages only: `npm ci --omit=dev`.
5. Set the environment. `.env` is not shipped.
   - `APP_ENV=production`. Without it and without `NODE_ENV` the app runs as `development`, and a 500 answer shows the error message.
   - `PORT`, and for PostgreSQL and MySQL `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_NAME`.
   - `COOKIE_SECRET`, a long random value, for `full`. It does not start without one.
6. With a database, apply migrations before the new version starts: `npx spinajs migrate-up`.
7. Start with `SPINAJS_MANIFEST_MODE=require node lib/index.js`.

[Deploying](manifest/deploying.md) covers images, bundles and health checks. Go through the [production checklist](manifest/production-checklist.md) before the first release.

## Working with coding agents

Every app has an `AGENTS.md` and a one-line `CLAUDE.md` that imports it, so Claude Code and the agents that read `AGENTS.md` get the same text. It holds the build, doctor and test loop, the rules the checks enforce (access decorators, where classes live, DTO validation, ESM imports), the rules for new code, where things are, and links to the documentation.

Give an agent the loop as its definition of done: a change is finished when `npm run build`, `npm run doctor` and `npm test` all pass. Every doctor finding names its rule code, and `npx spinajs doctor --format json` prints the findings as JSON for a tool to read.

## Next steps

- [Core concepts](core-concepts.md): the container, the configuration, the manifest and errors.
- [Project layout](project-layout.md): every file, and where new code goes.
- [Examples](examples/README.md): one short sample per part, and a REST API with the ORM.
- [Recipes](recipes/README.md): sign-in, jobs, uploads, emails and other features, step by step.
- [All packages](README.md): every `@spinajs/*` package with its guide.
- [Using the docs with AI agents](ai-agents.md): connect the docs to your coding agent.
