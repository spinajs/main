# Working on {{name}}

A SpinaJS app (template `{{template}}`): TypeScript, ESM, Node 22. Read this before you change code.

## The loop

Run these after every change, in this order, and fix what they report before you go on:

1. `{{run}} build`: compiles `src/` to `lib/`, then `spinajs build` writes `app.manifest.json`. It fails on any analyzer error or warning.
2. `{{run}} doctor`: `spinajs doctor` checks the manifest: routes without an access rule, injections nothing provides, configuration problems. It fails on any error or warning. Every line names its rule code, for example `HTTP002`; `{{exec}} spinajs doctor --format json` prints the findings as JSON.
3. `{{run}} test`: builds again, compiles `test/` to `lib-test/` and runs mocha.

The manifest is a snapshot of the code: a controller, route or DTO added after the last build is not loaded. Build before you start or test the app.

## Rules the checks enforce

- Every route has `@Public('<reason>')`, `@Policy(...)`, `@AllowAnonymous()` or `@Access('<permission>')` on the route or on its controller class (doctor rule `HTTP002`). Routes here use `@Access('<permission>')` from `@spinajs/authz-http`; `@Public` is for routes open on purpose, such as the health check.
- Controllers live in `src/controllers/`. `system.dirs` in the `src/config/` files lists the folders the app loads classes from; a class elsewhere is not loaded.
- Request bodies are validated against the TypeScript type of the route argument. Add limits with JSDoc tags on DTO properties (`@minLength`, `@maximum`, `@format email`).
- Configuration lives in `src/config/*.ts`: one default-exported object per file, merged into one tree.
- Local imports end in `.js` (ESM with `nodenext`).

## Rules for new code

- A service gets its dependencies (`@Autoinject`), its configuration (`@Config`) and its log (`@Logger`) by injection.
- A controller action takes its values as arguments. A value of the request that must be checked first, such as the caller or a header, is a [route argument](https://github.com/spinajs/main/blob/master/docs/http/05-custom-route-arguments.md) that gives the valid value or throws, not a function call in the first line of the action.

## Before you write your own

SpinaJS has a package for most infrastructure. Before you write a registry, cache, timer, retry loop or client wrapper, find the need below and read its page. The page lists the packages to install: use the exact version the other `@spinajs` packages have in `package.json`, and import each one in `src/app.ts`.

| Need | Package and page |
| --- | --- |
| Replace a service, or swap it in tests | [`@spinajs/di`](https://github.com/spinajs/main/blob/master/docs/di/recipes/01-replace-a-service.md) |
| A list of handlers, checks or formats that grows | [`@spinajs/di`](https://github.com/spinajs/main/blob/master/docs/di/recipes/02-plugin-point.md) |
| Pick one implementation by name | [`@spinajs/di`](https://github.com/spinajs/main/blob/master/docs/di/recipes/06-choose-by-name.md) |
| Open something at startup, close it at shutdown | [`@spinajs/di`](https://github.com/spinajs/main/blob/master/docs/di/recipes/04-initialize-and-shut-down.md) |
| Change a route, service or model of a package | [`@spinajs/di`](https://github.com/spinajs/main/blob/master/docs/recipes/13-customize-a-package-without-forking.md) |
| Settings per environment | [`@spinajs/configuration`](https://github.com/spinajs/main/blob/master/docs/configuration/recipes/02-values-per-environment.md) |
| Passwords and API keys | [`@spinajs/configuration`](https://github.com/spinajs/main/blob/master/docs/configuration/recipes/03-keep-secrets-out-of-files.md) |
| Slow work outside the request | [`@spinajs/queue`](https://github.com/spinajs/main/blob/master/docs/queue/recipes/01-run-a-background-job.md) |
| Work at set times | [`@spinajs/scheduler`](https://github.com/spinajs/main/blob/master/docs/scheduler/recipes/01-run-a-recurring-job.md) |
| A process with several steps, waits or approvals | [`@spinajs/workflow`](https://github.com/spinajs/main/blob/master/docs/workflow/recipes/01-run-a-process-that-survives-restarts.md) |
| Cache a result, a query or a response | [`@spinajs/cache`](https://github.com/spinajs/main/blob/master/docs/recipes/09-cache-reads.md) |
| Limit how often a route is called | [`@spinajs/http`](https://github.com/spinajs/main/blob/master/docs/http/recipes/06-rate-limit-routes.md) |
| A create request that clients may repeat | [`@spinajs/idempotency`](https://github.com/spinajs/main/blob/master/docs/http/recipes/07-make-create-safe-to-retry.md) |
| Receive webhooks | [`@spinajs/idempotency`](https://github.com/spinajs/main/blob/master/docs/idempotency/recipes/02-process-each-webhook-once.md) |
| Store files on disk, S3 or FTP | [`@spinajs/fs`](https://github.com/spinajs/main/blob/master/docs/fs/recipes/01-named-providers.md) |
| Send mail | [`@spinajs/email`](https://github.com/spinajs/main/blob/master/docs/email/recipes/01-send-a-templated-email.md) |
| PDF, spreadsheet, CSV or HTML output | [`@spinajs/templates`](https://github.com/spinajs/main/blob/master/docs/templates/recipes/01-render-a-template.md) |
| Push updates to open pages | [`@spinajs/http-socket`](https://github.com/spinajs/main/blob/master/docs/recipes/08-push-live-updates.md) |
| Sign-in and permissions | [`@spinajs/authn-*` and `authz-*`](https://github.com/spinajs/main/blob/master/docs/recipes/02-sign-in-and-protect-routes.md) |
| Several customers in one app | [`@spinajs/tenancy`](https://github.com/spinajs/main/blob/master/docs/recipes/03-build-a-multi-tenant-app.md) |
| Who changed what, and when | [`@spinajs/audit`](https://github.com/spinajs/main/blob/master/docs/recipes/12-keep-an-audit-trail.md) |
| Logs, metrics, traces, health checks | [`@spinajs/log` and `telemetry`](https://github.com/spinajs/main/blob/master/docs/recipes/07-make-the-app-observable.md) |
| Stripe, Sentry and other outside tools | [Integrations](https://github.com/spinajs/main/blob/master/docs/integrations/README.md) |

No row fits: look in the [documentation index](https://github.com/spinajs/main/blob/master/docs/README.md) before you write it.

## Where things are

| Path | What |
| --- | --- |
| `src/index.ts` | Entry: starts the server, stops it on SIGINT and SIGTERM |
| `src/app.ts` | Imports the sign-in and access packages at the top; boot order: bootstrappers, configuration, ORM, controllers, HTTP server, then the scheduler |
| `src/controllers/` | HTTP controllers |
| `src/dto/` | Request body types |
| `src/models/` | ORM models; `src/app.ts` imports each one |
| `src/migrations/` | Schema migrations |
| `src/schedules/` | Scheduled tasks; they run while the app runs |
| `src/config/authz.ts` | Permissions and the roles that grant them |
| `src/db.ts` | Imports the database driver; `src/app.ts` imports it |
| `src/config/` | Configuration |
| `test/` | mocha suites; `test/support/app.ts` boots the app per test with `useTestApp` |

## Database

- A model is registered when its module is imported: import every new model in `src/app.ts`.
- Schema changes are migrations in `src/migrations/`. `{{run}} migrate:create -- AddDueDate` writes one with a timestamp in its class name; `{{run}} migrate` applies the pending ones. The app never migrates on its own and refuses to start while a migration is pending.
- The tests migrate their database before every test (`test/support/app.ts`); `test/support/database.ts` picks the test database.
- `src/config/db.ts` holds the connection, named `default`.
- `spinajs` commands such as `migrate-up` import the built `lib/app.js` first (`system.cli.imports` in `src/config/cli.ts`), so they see the driver, the models and the packages `src/app.ts` imports. Build before you run them. Import a new model or package in `src/app.ts`, not in a config file. Change the schema through `connection` in a migration's `up()`; model work belongs in `data()`.

## Access and sign-in

- Declare every permission in `src/config/authz.ts` (`authz.permissions`) and grant it to a role (`authz.rbac.roles`). The app refuses to boot on a permission `@Access` names but the config does not declare.
- Users sign in with `POST /auth/login` and the body `{ "login": "...", "password": "..." }` (`@spinajs/authn-http`). After `{{run}} migrate`, create one with `{{exec}} spinajs rbac:user-create -e ada@example.com -l ada -p "$PASSWORD" -r member` (read the password with `read -rs PASSWORD`, never type it into the command) and turn it on with `{{exec}} spinajs rbac:user-activate ada true`. In tests, `create()` and `activate()` from `@spinajs/users` do the same (`test/todos.test.ts`).
- An unsafe request (`POST`, `PUT`, `DELETE`) that carries the session cookie needs an `Origin` header of the app itself, or the CSRF guard answers 403.
- `src/config/authz.ts` declares `authz:assignments.manage` because granting a role goes through `AuthzAdmin`, which checks it even for the CLI; keep it.
- Production needs `COOKIE_SECRET` in the environment (`.env` is not shipped); without it the app refuses to boot.
- Schedules live in `src/schedules/` and run while the app runs. A schedule runs as SYSTEM, so it says why with `@SystemTask('<reason>')` from `@spinajs/util` (doctor rule `AUTHZ009`).
- Reset and invite mails are sent from the app process (`authn.local.mail.delivery: 'inline'` in `src/config/authn.ts`; the app has no queue), through the `email` connection named by `email.defaultConnection`. The app ships none: until you add one, each reset or invite logs an error and no mail goes out.

## Documentation

- [Documentation index](https://github.com/spinajs/main/blob/master/docs/README.md)
- [Controllers and routing](https://github.com/spinajs/main/blob/master/docs/http/02-controllers-and-routing.md)
- [DTO constraints with JSDoc tags](https://github.com/spinajs/main/blob/master/docs/validation/09-dto-constraints-jsdoc.md)
- [Migrations](https://github.com/spinajs/main/blob/master/docs/orm/10-migrations.md)
- [Models](https://github.com/spinajs/main/blob/master/docs/orm/02-models.md)
- [Protecting routes](https://github.com/spinajs/main/blob/master/docs/authz-http/01-protecting-routes.md)
- [Roles and permissions](https://github.com/spinajs/main/blob/master/docs/authz-rbac/03-roles-and-permissions.md)
- [Login routes](https://github.com/spinajs/main/blob/master/docs/authn-http/08-login-logout-and-mfa-routes.md)
- [spinajs doctor](https://github.com/spinajs/main/blob/master/docs/compiler/doctor.md)
- [Testing with useTestApp](https://github.com/spinajs/main/blob/master/docs/testing/README.md)
