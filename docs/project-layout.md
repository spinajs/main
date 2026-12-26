# Project layout

Every app that `npm create spinajs` writes has the same folders. This page shows what each file is for, which folders the framework loads classes from, and where new code goes.

## The files

The `api` template writes these 24 files:

```tree
my-app/
  src/
    config/
      fs.ts  # file providers
      http.ts  # port, from PORT
      logger.ts  # log targets and rules
      system.ts  # scanned folders, manifest mode
    controllers/
      HealthController.ts  # GET /health
      TodoController.ts  # GET /todos, POST /todos
    dto/
      CreateTodoDto.ts  # body of POST /todos
    app.ts  # boot order
    env.ts  # loads .env
    index.ts  # entry: start and shut down
  test/
    support/
      app.ts  # test configuration, startServer()
      env.ts  # test environment
    health.test.ts
    todos.test.ts
  .env  # local values, not in git
  .env.example  # the same keys, in git
  .gitignore
  .mocharc.json
  AGENTS.md  # the loop and the rules, for coding agents
  CLAUDE.md  # imports AGENTS.md
  README.md
  package.json
  tsconfig.json  # src/ to lib/
  tsconfig.test.json  # test/ to lib-test/
```

`--pm pnpm` adds `.npmrc` and `--pm yarn` adds `.yarnrc.yml`: SpinaJS needs a flat `node_modules`.

The build and the tests write more. All of it is in `.gitignore`:

| Path | Written by | What |
| --- | --- | --- |
| `lib/` | `npm run build` | The compiled `src/`. The app runs from here. |
| `app.manifest.json` | `npm run build` | The manifest: the list of routes, schemas and services the app boots from. |
| `lib-test/` | `npm test` | The compiled `test/`. |

## What each part is for

| Path | Put here | Loaded by |
| --- | --- | --- |
| `src/index.ts` | Start and shutdown. You rarely change it. | `npm start` |
| `src/app.ts` | The boot order, and an `import` of each package or module that registers something | `src/index.ts`, the tests |
| `src/config/` | One default-exported object per file; all files merge into one tree | the configuration, from `lib/config/` |
| `src/controllers/` | HTTP controllers | the app at start, which reads [the folders listed in the configuration](#folders-the-app-loads-classes-from) |
| `src/dto/` | Types of request bodies; their JSDoc tags become validation rules | the controllers that import them |
| `test/` | mocha suites | `npm test` |
| `test/support/app.ts` | The configuration and the server start the suites share | the suites |

## What the other templates add

| Path | `api-orm` | `full` | What |
| --- | --- | --- | --- |
| `src/db.ts` | yes | yes | Imports the database driver |
| `src/config/db.ts` | yes | yes | The connection |
| `src/config/migrations.ts`, `src/config/cli.ts` | yes | yes | Where migrations are; what the `spinajs` commands import |
| `src/models/` | yes | yes | ORM models |
| `src/migrations/` | yes | yes | Database migrations |
| `test/support/database.ts` | yes | yes | The test database |
| `docker-compose.yml` | with `--db postgres` or `mysql` | with `--db postgres` or `mysql` | A local database |
| `src/config/authn.ts`, `authz.ts`, `cookie.ts`, `db-aliases.ts` | no | yes | Sign-in, permissions, the cookie secret, the session connection |
| `src/config/schedules.ts`, `src/schedules/` | no | yes | Scheduled tasks |

`app.ts`, `TodoController.ts` and some test files differ between the templates too. [`create-spinajs`](create-spinajs/README.md#templates) lists every file.

## Folders the app loads classes from

Some classes are found by folder. The configuration lists the folders under `system.dirs`:

| Key | Classes | Package | In the templates |
| --- | --- | --- | --- |
| `system.dirs.controllers` | HTTP controllers | [`http`](http/03-controller-discovery.md) | all |
| `system.dirs.migrations` | Database migrations | [`orm`](orm/10-migrations.md) | `api-orm`, `full` |
| `system.dirs.schedules` | Scheduled tasks | [`scheduler`](scheduler/README.md) | `full` |
| `system.dirs.socketControllers` | Socket controllers | [`http-socket`](http-socket/01-socket-server.md) | none |
| `system.dirs.cli` | Commands for the `spinajs` bin | [`cli`](cli/05-command-discovery.md) | none |
| `system.dirs.workflows` | Workflows | [`workflow`](workflow/README.md) | none |

`src/config/system.ts` of the `api` template:

```ts title="src/config/system.ts"
import { join } from 'node:path';

const built = (dir: string) => join(process.cwd(), 'lib', dir);

export default {
  system: {
    dirs: {
      controllers: [built('controllers')],
    },
    manifest: { mode: 'prefer' },
  },
};
```

- The paths point at `lib/`, the compiled code, not at `src/`.
- They start at the working directory. Start the app from its root.
- `spinajs build` reads the same keys. It reports a controller outside these folders as [CMP006](compiler/diagnostics/CMP006.md), and the app does not load it.
- Packages add folders of their own. Your list is joined with theirs, it does not replace them.

## Where new code goes

| You add | Where | Then |
| --- | --- | --- |
| A route | A class in `src/controllers/` | Build |
| A request body | A class in `src/dto/` | Use it as the type of a `@Body()` argument, build |
| A service | Any folder, for example `src/services/` | Import it where it is used. One that replaces another service is imported in `src/app.ts`. |
| A setting | A file in `src/config/` | Read it with `@Config('<path>')` and [register a schema](configuration/recipes/01-validated-config-section.md). Without one `npm run doctor` fails. |
| A value for one environment | `<name>.<env>.ts` in `src/config/`, for example `http.prod.ts` | Set `APP_ENV` |
| A model | `src/models/` | Import it in `src/app.ts` |
| A migration | `npm run migrate:create -- <Name>` | Build, then `npm run migrate` |
| A scheduled task or a command | A folder listed under `system.dirs` | Build |

Local imports end in `.js`, also in TypeScript files: the app is compiled as ES modules.

## Related

- [Getting started](getting-started.md): create an app and run it.
- [Core concepts](core-concepts.md): the boot order, the container, the configuration and the manifest.
- [The `api` template](create-spinajs/05-api-template.md): every file, route and setting in detail.
- [Config files](configuration/03-config-files.md): the folders that are searched and the merge order.
