# Getting started

Five commands take you from nothing to a running SpinaJS API: `npm create spinajs@latest my-app`, `cd my-app`, `npm run build`, `npm test` and `npm start`. After that you repeat one loop for every change: build, doctor, test. This page walks through both, then shows how to add a route, validate a request body, add a database, deploy, and let a coding agent work on the app.

## Requirements

- Node.js 22 or later.
- npm, pnpm or Yarn.
- Docker, only for `--db postgres` or `--db mysql`: the app comes with a `docker-compose.yml` that starts a local database.

## Create an app

```sh
npm create spinajs@latest my-app
```

In a terminal it asks for every value you did not give as a flag, with the default in brackets:

| Question | Default |
| --- | --- |
| Project directory | `spinajs-app` (asked only when you give no directory) |
| Template | `api` |
| Database (templates with a database only) | `sqlite` |
| Package manager | the one running the command |
| Install dependencies now? | yes |
| Create a git repository? | yes |

To create an app without a question, give the flags and `--yes`:

```sh
npm create spinajs@latest my-app -- --template api-orm --db sqlite --yes
```

npm reads flags after the package name as its own options, so `--` is needed to pass them on to the creator. `pnpm create spinajs my-app --template api-orm` and `yarn create spinajs my-app --template api-orm` need no `--`. Without a terminal, or with the `CI` environment variable set to anything but an empty string, `0` or `false`, it asks nothing and takes the defaults, as with `--yes`. Every flag is listed in [`create-spinajs`](create-spinajs/README.md#options).

When it is done it prints the next steps; for the `api` template:

```
Next steps:
  cd my-app
  npm run build      compile and write app.manifest.json
  npm run doctor     check routes, injections and configuration
  npm run test
  npm run start      then open http://localhost:3000/health

AGENTS.md describes this loop for coding agents.
```

With `--no-install` it starts with `npm install`. A database template adds `npm run migrate    create the tables` before `npm run start`, and `--db postgres` or `--db mysql` adds `docker compose up -d   start the database` before the build.

Then open <http://localhost:3000/health>.

## Pick a template

| Template | Packages | What you get | Pick it when |
| --- | --- | --- | --- |
| `api` (default) | `@spinajs/http` and its base set | One health route, an in-memory todo controller with a validated DTO, tests | You want to try the framework in a minute, or the service owns no database |
| `api-orm` | `api` plus `@spinajs/orm`, `@spinajs/orm-cli` and a driver (`--db sqlite`, `postgres` or `mysql`; default `sqlite`) | A `Todo` model, a migration, a model-backed todo controller, `migrate` scripts | You build a CRUD service |
| `full` | `api-orm` plus `users`, `authn`, `authn-http`, `authn-local`, `authn-orm`, `authn-session`, `session-provider-db`, `authz`, `authz-http`, `authz-rbac` and `scheduler` | Password sign-in with database sessions, every todo route guarded by `@Access`, an hourly schedule | You need sign-in, roles and background work |

The file tree of each template is in [`create-spinajs`](create-spinajs/README.md#templates).

## The loop

| Command | What it does |
| --- | --- |
| `npm run build` | `tsc` compiles `src/` to `lib/`, then `spinajs build` writes `app.manifest.json`. It fails on any analyzer error or warning. |
| `npm run doctor` | `spinajs doctor` checks the manifest: routes without an access rule, injections nothing provides, configuration problems. It fails on any error or warning. |
| `npm test` | Builds, compiles `test/` to `lib-test/` and runs mocha. |
| `npm start` | Starts the server from `lib/`. |

The manifest is a snapshot of the code. A controller, route or DTO you add after the last build is not loaded, and a body is validated against the schema of the last build. Run `npm run build` after every code change, before you start or test the app ([When to rebuild the manifest](whats-new-4.0.md#when-to-rebuild-the-manifest)).

The generated `src/config/system.ts` sets the manifest mode to `prefer`: in development a missing manifest falls back to discovery. In production set `SPINAJS_MANIFEST_MODE=require`, so a missing or stale manifest stops the boot instead of serving something you did not test ([`off`, `prefer` or `require`](whats-new-4.0.md#off-prefer-or-require)).

## Your first route

Add `src/controllers/HelloController.ts`:

```ts
import { BaseController, BasePath, Get, Ok, Param, Public } from '@spinajs/http';

@BasePath('hello')
@Public('Greeting open to everyone')
export class HelloController extends BaseController {
  @Get('/')
  public greet() {
    return new Ok({ message: 'Hello' });
  }

  @Get(':name')
  public greetName(@Param() name: string) {
    return new Ok({ message: `Hello ${name}` });
  }
}
```

Every route needs an access rule: `@Public('<reason>')`, `@Access('<permission>')`, `@Policy(...)` or `@AllowAnonymous()`, on the route or on its class. Leave `@Public` out and `npm run doctor` fails with `HTTP002`, which names the route with no access rule. Rebuild and call it:

```sh
npm run build
npm start
curl http://localhost:3000/hello/ada
```

## Validation from types

The `api` template's `src/dto/CreateTodoDto.ts`:

```ts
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

`spinajs build` turns the type and its JSDoc tags into a schema in the manifest. A route that takes `@Body() dto: CreateTodoDto` refuses a body that does not match: `POST /todos` with `{}` answers `400` with an `application/problem+json` body whose `errors` list the failing field. The tags you can use are listed in [DTO constraints with JSDoc tags](validation/09-dto-constraints-jsdoc.md).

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

1. Build in CI: `npm ci`, `npm run build`, `npm run doctor`, `npm test`.
2. Ship `lib/`, `app.manifest.json`, `package.json` and the lock file.
3. On the server install the runtime packages only: `npm ci --omit=dev`.
4. Set the environment `.env` gave you in development, because `.env` is not shipped: `PORT`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_NAME` for PostgreSQL and MySQL, and `COOKIE_SECRET` (a long random value) for `full`, which refuses to boot without it.
5. Apply migrations as a release step, before the new version starts: `npx spinajs migrate-up`.
6. Start with `SPINAJS_MANIFEST_MODE=require node lib/index.js`.

Build the manifest with the `APP_ENV` and paths of the deployment. [Deploying](manifest/deploying.md) covers images, bundles and a manifest built in another directory.

## Working with coding agents

Every app has an `AGENTS.md` and a one-line `CLAUDE.md` that imports it, so Claude Code and the agents that read `AGENTS.md` get the same text. It holds the build, doctor and test loop, the rules the checks enforce (access decorators, where classes live, DTO validation, ESM imports), where things are, and links to the documentation.

Give an agent the loop as its definition of done: a change is finished when `npm run build`, `npm run doctor` and `npm test` all pass. Every doctor finding names its rule code, and `npx spinajs doctor --format json` prints the findings as JSON for a tool to read.

## Next steps

- [HTTP](http/README.md): controllers, routes, responses and middleware.
- [ORM](orm/README.md): models, queries, relations and migrations.
- [Access control for routes](authz-http/README.md): `@Access`, policies and roles.
- [Testing](testing/README.md): `useTestApp` and the test helpers.
- [`create-spinajs`](create-spinajs/README.md): every option of the creator, the templates and how they are tested.
