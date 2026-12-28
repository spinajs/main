# {{name}}

A [SpinaJS](https://github.com/spinajs/main) app created with `create-spinajs` from the `full` template: password sign-in with database sessions, role-based access on every todo route, a todo list in the database, an hourly schedule, and tests.

## Run it

If you created the app with `--no-install`, run `{{install}}` first.

```sh
{{dbStart}}{{run}} build
{{run}} migrate
{{run}} start
```

Then open <http://localhost:3000/health>. Set `PORT` in `.env` to use another port.

## First user

```sh
read -rs PASSWORD
{{exec}} spinajs rbac:user-create -e ada@example.com -l ada -p "$PASSWORD" -r member
{{exec}} spinajs rbac:user-activate ada true
```

`read -rs` asks for the password without echoing it, so it stays out of the shell history (on Windows run it in Git Bash or WSL). A new account is inactive until `rbac:user-activate` turns it on.

Sign in, then call a guarded route with the session cookie:

```sh
curl -c cookies.txt -H 'content-type: application/json' -d "{\"login\":\"ada\",\"password\":\"$PASSWORD\"}" http://localhost:3000/auth/login
curl -b cookies.txt http://localhost:3000/todos
```

A browser or another client that sends the session cookie on `POST`, `PUT` or `DELETE` must send an `Origin` header of the app itself: the CSRF guard refuses the request otherwise.

`.env` holds a random `COOKIE_SECRET` made for this app; keep it out of git.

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
| `src/controllers/` | HTTP controllers; every route carries an access rule (`@Access` here, `@Public` on the health route) |
| `src/dto/` | Request body types; JSDoc tags such as `@minLength` become validation rules |
| `src/models/` | ORM models; `src/app.ts` imports each one |
| `src/migrations/` | Schema migrations |
| `src/schedules/` | Scheduled tasks, run while the app runs |
| `src/config/authz.ts` | Permissions and the roles that grant them |
| `src/config/` | Configuration, one object per file |
| `test/` | mocha suites, booted with `useTestApp` from `@spinajs/testing` |

## Production

Run `{{run}} build`, then ship `lib/`, `app.manifest.json`, `package.json` and the lock file. Install production dependencies only and start with `SPINAJS_MANIFEST_MODE=require`: the app loads only what the manifest lists and stops at boot when the manifest is missing or stale. Run `{{exec}} spinajs migrate-up` as a deploy step before the new version starts. `.env` is not shipped: a PostgreSQL or MySQL app reads `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_NAME` from the production environment. For a MySQL server on another host add `ssl` to `Options` in `src/config/db.ts`; without it the login fails, see [Login without TLS](https://github.com/spinajs/main/blob/master/docs/orm-mysql/01-mysql-driver.md#login-without-tls). Set `COOKIE_SECRET` in the production environment to a long random value, for example the output of `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`. Without it the app refuses to boot. Configure an `email` connection (`email.connections`, `email.defaultConnection`) before production, or reset and invite mails are not sent. See [Deploying a manifest-built app](https://github.com/spinajs/main/blob/master/docs/manifest/deploying.md).

## Telemetry

SpinaJS apps send an anonymous usage event at most once a day: a hashed project id and the versions of the `@spinajs/*` packages. Turn it off with `SPINAJS_USAGE_DISABLED=1`. [What is sent](https://github.com/spinajs/main/blob/master/docs/usage/README.md).

## Learn more

- [Getting started](https://github.com/spinajs/main/blob/master/docs/getting-started.md)
- [Documentation index](https://github.com/spinajs/main/blob/master/docs/README.md)
- `AGENTS.md`: the build and doctor loop, for coding agents
