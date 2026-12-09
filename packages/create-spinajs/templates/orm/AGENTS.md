# Working on {{name}}

A SpinaJS app (template `{{template}}`): TypeScript, ESM, Node 22. Read this before you change code.

## The loop

Run these after every change, in this order, and fix what they report before you go on:

1. `{{run}} build`: compiles `src/` to `lib/`, then `spinajs build` writes `app.manifest.json`. It fails on any analyzer error or warning.
2. `{{run}} doctor`: `spinajs doctor` checks the manifest: routes without an access rule, injections nothing provides, configuration problems. It fails on any error or warning. Every line names its rule code, for example `HTTP002`; `{{exec}} spinajs doctor --format json` prints the findings as JSON.
3. `{{run}} test`: builds again, compiles `test/` to `lib-test/` and runs mocha.

The manifest is a snapshot of the code: a controller, route or DTO added after the last build is not loaded. Build before you start or test the app.

## Rules the checks enforce

- Every route has `@Public('<reason>')`, `@Policy(...)`, `@AllowAnonymous()` or `@Access('<permission>')` on the route or on its controller class (doctor rule `HTTP002`). This app has no authentication, so its routes use `@Public`.
- Controllers live in `src/controllers/`. `system.dirs` in the `src/config/` files lists the folders the app loads classes from; a class elsewhere is not loaded.
- Request bodies are validated against the TypeScript type of the route argument. Add limits with JSDoc tags on DTO properties (`@minLength`, `@maximum`, `@format email`).
- Configuration lives in `src/config/*.ts`: one default-exported object per file, merged into one tree.
- Local imports end in `.js` (ESM with `nodenext`).

## Where things are

| Path | What |
| --- | --- |
| `src/index.ts` | Entry: starts the server, stops it on SIGINT and SIGTERM |
| `src/app.ts` | Boot order: bootstrappers, configuration, ORM, controllers, HTTP server |
| `src/controllers/` | HTTP controllers |
| `src/dto/` | Request body types |
| `src/models/` | ORM models; `src/app.ts` imports each one |
| `src/migrations/` | Schema migrations |
| `src/db.ts` | Imports the database driver; `src/app.ts` imports it |
| `src/config/` | Configuration |
| `test/` | mocha suites; `test/support/app.ts` boots the app per test with `useTestApp` |

## Database

- A model is registered when its module is imported: import every new model in `src/app.ts`.
- Schema changes are migrations in `src/migrations/`. `{{run}} migrate:create -- AddDueDate` writes one with a timestamp in its class name; `{{run}} migrate` applies the pending ones. The app never migrates on its own and refuses to start while a migration is pending.
- The tests migrate their database before every test (`test/support/app.ts`); `test/support/database.ts` picks the test database.
- `src/config/db.ts` holds the connection, named `default`.
- `spinajs` commands such as `migrate-up` import the built `lib/app.js` first (`system.cli.imports` in `src/config/cli.ts`), so they see the driver, the models and the packages `src/app.ts` imports. Build before you run them. Import a new model or package in `src/app.ts`, not in a config file. Change the schema through `connection` in a migration's `up()`; model work belongs in `data()`.

## Documentation

- [Documentation index](https://github.com/spinajs/main/blob/master/docs/README.md)
- [Controllers and routing](https://github.com/spinajs/main/blob/master/docs/http/02-controllers-and-routing.md)
- [DTO constraints with JSDoc tags](https://github.com/spinajs/main/blob/master/docs/validation/09-dto-constraints-jsdoc.md)
- [Migrations](https://github.com/spinajs/main/blob/master/docs/orm/10-migrations.md)
- [Models](https://github.com/spinajs/main/blob/master/docs/orm/02-models.md)
- [spinajs doctor](https://github.com/spinajs/main/blob/master/docs/compiler/doctor.md)
- [Testing with useTestApp](https://github.com/spinajs/main/blob/master/docs/testing/README.md)
