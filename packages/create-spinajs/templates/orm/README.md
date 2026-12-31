# {{name}}

A [SpinaJS](https://github.com/spinajs/main) HTTP API created with `create-spinajs` from the `api-orm` template: a health route, a todo list stored through `@spinajs/orm` with a model and a migration, request validation, and tests.

## Run it

If you created the app with `--no-install`, run `{{install}}` first.

```sh
{{dbStart}}{{run}} build
{{run}} migrate
{{run}} start
```

Then open <http://localhost:3000/health>. Set `PORT` in `.env` to use another port.

## Scripts

| Script | What it does |
| --- | --- |
| `{{run}} build` | Compiles `src/` to `lib/` and writes `app.manifest.json` with `spinajs build`; fails on any analyzer error or warning |
| `{{run}} doctor` | Runs `spinajs doctor` on the manifest: routes without an access rule, missing injections, configuration problems |
| `{{run}} test` | Builds, compiles `test/` to `lib-test/` and runs mocha |
| `{{run}} start` | Starts the server from `lib/` |
| `{{run}} dev` | Builds, migrates, then starts |
| `{{run}} migrate` | Applies pending migrations (`spinajs migrate-up`) |
| `{{run}} migrate:create -- <Name>` | Writes a new migration into `src/migrations/` |

`build` and `doctor` stop on warnings too. To stop on errors only, drop `--fail-on-warning` from `build` and use `--fail-on error` in `doctor`.

## Layout

| Path | What |
| --- | --- |
| `src/index.ts` | Entry: starts the server and stops it on SIGINT and SIGTERM |
| `src/app.ts` | Boot order |
| `src/controllers/` | HTTP controllers; every route carries an access rule (`@Public` here) |
| `src/dto/` | Request body types; JSDoc tags such as `@minLength` become validation rules |
| `src/models/` | ORM models; `src/app.ts` imports each one |
| `src/migrations/` | Schema migrations |
| `src/config/` | Configuration, one object per file |
| `test/` | mocha suites, booted with `useTestApp` from `@spinajs/testing` |

## Production

Run `{{run}} build`, then ship `lib/`, `app.manifest.json`, `package.json` and the lock file. Install production dependencies only and start with `SPINAJS_MANIFEST_MODE=require`: the app loads only what the manifest lists and stops at boot when the manifest is missing or stale. Run `{{exec}} spinajs migrate-up` as a deploy step before the new version starts. `.env` is not shipped: a PostgreSQL or MySQL app reads `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_NAME` from the production environment. For a MySQL server on another host add `ssl` to `Options` in `src/config/db.ts`; without it the login fails, see [Login without TLS](https://github.com/spinajs/main/blob/master/docs/orm-mysql/01-mysql-driver.md#login-without-tls). See [Deploying a manifest-built app](https://github.com/spinajs/main/blob/master/docs/manifest/deploying.md).

## Telemetry

SpinaJS apps send an anonymous usage event at most once a day: a hashed project id and the versions of the `@spinajs/*` packages. Turn it off with `SPINAJS_USAGE_DISABLED=1`. [What is sent](https://github.com/spinajs/main/blob/master/docs/usage/README.md).

## Learn more

- [Getting started](https://github.com/spinajs/main/blob/master/docs/getting-started.md)
- [Documentation index](https://github.com/spinajs/main/blob/master/docs/README.md)
- `AGENTS.md`: the build and doctor loop, for coding agents
