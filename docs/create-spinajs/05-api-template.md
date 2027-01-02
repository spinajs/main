# The `api` template

The `api` template is an HTTP API without a database: a health route, an in-memory todo list with request validation, and tests. [`scaffold()`](03-scaffolding.md) builds it from two layers, `base` and `api`. This page describes the application you get.

## How it works

The generated application starts in `src/index.ts`.

1. `src/index.ts` calls `startApp()` from `src/app.ts`.
2. `startApp()` runs `bootstrap()` of every registered `Bootstrapper`.
3. It resolves `Configuration`. The files of `src/config/` are loaded; `src/config/http.ts` imports `src/env.ts`, which reads `.env`.
4. It resolves `fsService`. `HttpServer` needs a file provider.
5. It resolves `Controllers`, which loads the controllers.
6. It resolves `HttpServer`, calls `start()` and returns the server.
7. On `SIGINT` or `SIGTERM`, `src/index.ts` calls `server.stop()`, then `DI.dispose()` (which closes what the container built; in `full` that drains the scheduler), and exits with code `0`.

## Files

`scaffold()` writes these 24 files for `template: 'api'` and `pm: 'npm'`.

| Path | Layer | What |
| --- | --- | --- |
| `package.json` | generated | See [Generated `package.json`](04-generated-package-json.md). |
| `.env`, `.env.example` | generated | `PORT=3000`. See [Environment files](03-scaffolding.md#environment-files). |
| `.gitignore` | `base` | Ignores `node_modules/`, `lib/`, `lib-test/`, `app.manifest.json`, `__cache__/`, `.env` and SQLite files. |
| `.mocharc.json` | `base` | mocha with a 30 second timeout and `exit: true`. |
| `tsconfig.json` | `base` | Compiles `src/` to `lib/`. |
| `tsconfig.test.json` | `base` | Compiles `test/` to `lib-test/`. |
| `AGENTS.md`, `CLAUDE.md` | `base` | Instructions for coding agents: the build, doctor and test loop, the rules the checks enforce, the rules for new code, and a table of `@spinajs` packages to use before writing infrastructure code. `CLAUDE.md` includes `AGENTS.md`. |
| `README.md` | `api` | How to run, the scripts, the layout, production and telemetry notes. |
| `src/index.ts` | `base` | Entry: starts the server, stops it on `SIGINT` and `SIGTERM`. |
| `src/app.ts` | `base` | `startApp()`: the boot order. |
| `src/env.ts` | `base` | Loads `.env` into `process.env`. |
| `src/config/system.ts`, `http.ts`, `fs.ts`, `logger.ts` | `base` | The configuration, one default-exported object per file. |
| `src/controllers/HealthController.ts` | `base` | `GET /health`. |
| `src/controllers/TodoController.ts` | `api` | `GET /todos`, `POST /todos`. |
| `src/dto/CreateTodoDto.ts` | `base` | The body of `POST /todos`. |
| `test/support/env.ts`, `test/support/app.ts` | `base` | The test environment and the test boot. |
| `test/health.test.ts`, `test/todos.test.ts` | `base` | The mocha suites. |

`pm: 'pnpm'` adds `.npmrc`; `pm: 'yarn'` adds `.yarnrc.yml`. See [Package manager files](03-scaffolding.md#package-manager-files).

`{{name}}`, `{{template}}`, `{{install}}`, `{{run}}` and `{{exec}}` are filled in `README.md` and `AGENTS.md`. See [Tokens](03-scaffolding.md#tokens).

## HTTP surface

| Route | Request | Response |
| --- | --- | --- |
| `GET /health` | | `200` with `{ "status": "ok" }` |
| `GET /todos` | | `200` with an array of `{ "id": number, "title": string }` |
| `POST /todos` | JSON body `{ "title": string }`, 1 to 200 characters | `201` with the created `{ "id", "title" }` |
| `POST /todos` | a body that fails validation, for example `{}` | `400` |

- Both controllers carry `@Public('<reason>')` on the class. The application has no authentication.
- `CreateTodoDto.title` takes its limits from the JSDoc tags `@minLength 1` and `@maxLength 200`. See [DTO constraints with JSDoc tags](../validation/09-dto-constraints-jsdoc.md).
- `TodoController` keeps the todos in an array on the controller. A restart empties the list.
- A new todo gets the id `list length + 1`.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `http.port` | `number` | `PORT` from the environment, else `3000` | a port number | The port the HTTP server listens on. |
| `system.dirs.controllers` | `string[]` | `[<cwd>/lib/controllers]` | absolute paths | The folders controllers are loaded from. |
| `system.manifest.mode` | `string` | `'prefer'` | see [Deploying a manifest-built app](../manifest/deploying.md) | How the application uses `app.manifest.json`. |
| `fs.defaultProvider` | `string` | `'fs-temp'` | a name from `fs.providers` | The default file provider. |
| `fs.providers` | `object[]` | one `fsNative` provider named `fs-temp`, `basePath` the system temp directory | see [`@spinajs/fs`](../fs/README.md) | The file providers. |
| `logger.targets` | `object[]` | one `ConsoleTarget` named `Console` | | Where log entries go. |
| `logger.rules` | `object[]` | every logger at level `info` to `Console` | | Which entries reach which target. |

```ts title="src/config/http.ts"
import '../env.js';

export default {
  http: {
    port: Number(process.env.PORT ?? 3000),
  },
};
```

### Environment variables

| Variable | Read by | Effect |
| --- | --- | --- |
| `PORT` | `src/config/http.ts` | The HTTP port. `.env` sets it to `3000`. |
| `APP_ENV` | `test/support/env.ts` sets it to `test` when unset | The suites boot as `test`. With `APP_ENV` and `NODE_ENV` unset, the app boots as `development`. |
| `SPINAJS_USAGE_DISABLED` | `test/support/env.ts` sets it to `1` when unset | The suites send no usage event. See [`@spinajs/usage`](../usage/README.md). |

`src/env.ts` reads `.env` from the current directory with Node's own `process.loadEnvFile()`. It sets only the variables the process does not have yet: a real environment variable wins over `.env`. A missing `.env` is not an error.

## Scripts

[Generated `package.json`](04-generated-package-json.md#scripts) lists the commands. For this template:

| Script | What it does |
| --- | --- |
| `build` | Compiles `src/` to `lib/`, then `spinajs build` writes `app.manifest.json`. Fails on analyzer errors and warnings. |
| `doctor` | Runs [`spinajs doctor`](../compiler/doctor.md) on the manifest. Fails on errors and warnings. |
| `test` | Builds, compiles `test/` to `lib-test/`, runs mocha. |
| `start` | Starts `lib/index.js`. |
| `dev` | Builds, then starts. |

## Tests

- `test/support/app.ts` exports `TestConfiguration` and `startServer()`.
- `TestConfiguration` extends `FrameworkConfiguration`. It sets `http.port` to `0` and sends the log to a `BlackHoleTarget`.
- `startServer(app)` resolves `fsService`, `Controllers` and `HttpServer` on the test application, starts the server and returns `http://127.0.0.1:<port>`.
- Each suite calls `useTestApp({ configuration: TestConfiguration })` from [`@spinajs/testing`](../testing/README.md).
- `test/support/app.ts` imports `../../lib/app.js`: the suites run against the compiled application.

## Important behaviour

- Paths are built from `process.cwd()`: `.env`, `lib/controllers`. Start the application from its root directory.
- `system.dirs.controllers` points at `lib/`, not `src/`. A controller is loaded only after a build.
- `app.manifest.json` is a snapshot of the code. A controller, route or DTO added after the last build is not loaded: build before you start or test.
- A class outside `src/controllers/` is not loaded as a controller. Add its folder to `system.dirs` first.
- Every route needs an access rule on the route or on its controller: `@Public`, `@Policy`, `@AllowAnonymous` or `@Access`. `spinajs doctor` reports a route without one as `HTTP002`.
- Port `0` in the tests lets the system pick a free port, so suites do not collide with a running application.
- `tsconfig.json` compiles as `nodenext` ESM: local imports end in `.js`.
- `tsconfig.json` turns on `experimentalDecorators` and `emitDecoratorMetadata`, and turns off `useDefineForClassFields` and `strictPropertyInitialization`.
- `.env` and `app.manifest.json` are in `.gitignore`. Commit `.env.example`.

## Best practices

- Run `build`, `doctor`, `test` in this order after every change. `AGENTS.md` in the application states the same loop.
- Replace `@Public` on `TodoController` with `@Access` once `@spinajs/authz-http` is installed. The reason text on the controller says so.
- Put request limits on the DTO with JSDoc tags, not in the route body.
- Add a configuration file per section under `src/config/`. Each file default-exports one object; the objects are merged into one tree.
- Keep the boot order of `startApp()` when you add services: `Configuration` first, `fsService` before `HttpServer`.
- In a new suite, boot through `startServer()` of `test/support/app.ts`, so the test boot matches `startApp()`.

## Patterns and antipatterns

```ts
// Don't: no access rule, `spinajs doctor` fails the build loop with HTTP002
@BasePath('reports')
export class ReportController extends BaseController {
  @Get('/')
  public list() {
    return new Ok([]);
  }
}

// Do
@BasePath('reports')
@Public('Read-only demo data')
export class ReportController extends BaseController {
  @Get('/')
  public list() {
    return new Ok([]);
  }
}
```

```ts
// Don't: nodenext ESM does not resolve an import without the extension
import { CreateTodoDto } from '../dto/CreateTodoDto';

// Do
import { CreateTodoDto } from '../dto/CreateTodoDto.js';
```

## Examples

### Add a route with a validated body

Add the DTO in `src/dto/RenameTodoDto.ts`:

```ts
export class RenameTodoDto {
  /**
   * @minLength 1
   * @maxLength 200
   */
  public title: string;

  constructor(data: Partial<RenameTodoDto>) {
    Object.assign(this, data);
  }
}
```

Add the controller in `src/controllers/TodoTitleController.ts`, then run `build`, `doctor` and `test`:

```ts
import { BaseController, BasePath, Body, Ok, Post, Public } from '@spinajs/http';
import { RenameTodoDto } from '../dto/RenameTodoDto.js';

@BasePath('todo-titles')
@Public('Starter API without authentication')
export class TodoTitleController extends BaseController {
  @Post('/')
  public check(@Body() dto: RenameTodoDto) {
    return new Ok({ title: dto.title.trim() });
  }
}
```

### Test a route against the running server

```ts
import assert from 'node:assert/strict';
import { useTestApp } from '@spinajs/testing';
import { startServer, TestConfiguration } from './support/app.js';

describe('todo titles', () => {
  const app = useTestApp({ configuration: TestConfiguration });

  it('refuses an empty title', async () => {
    const base = await startServer(app());
    const res = await fetch(`${base}/todo-titles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '' }),
    });
    assert.equal(res.status, 400);
  });
});
```

### Run on another port

```sh
PORT=8080 npm run start
```

The variable from the shell wins over the `PORT=3000` line of `.env`.

## Related

- [Scaffolding](03-scaffolding.md): how the layers become these files.
- [Generated `package.json`](04-generated-package-json.md): the scripts and the pinned packages.
- [Controllers and routing](../http/02-controllers-and-routing.md): `@BasePath`, `@Get`, `@Post`, `@Body` and the response classes.
- [`spinajs doctor`](../compiler/doctor.md): the rules behind the `doctor` script.
- [Deploying a manifest-built app](../manifest/deploying.md): `app.manifest.json` in production.
- [`@spinajs/testing`](../testing/README.md): `useTestApp()`.
