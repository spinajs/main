# SpinaJS

Monorepo of the SpinaJS framework packages. Each package lives under `packages/` and is
published independently to npm under the `@spinajs/` scope.

## Start a new app

```bash
npm create spinajs@latest my-app
```

[Getting started](docs/getting-started.md) walks through the templates and the build, doctor and test loop.

## Work on the framework

```bash
npm install      # install once, at the repo root (npm workspaces)
npm run build    # build every package
npm test         # run every package's unit suite
```

To work on a single package, run its scripts from its own directory:

```bash
cd packages/orm && npm test
```

> Packages resolve each other through the workspace symlinks into their built `lib/` (ESM only since 4.0).
> After changing `packages/orm/src`, rebuild it (`npm run build` in that package)
> before running a dependent package's suite, or the dependent will keep testing the old code.

## Telemetry

Spinajs apps send an anonymous usage event at most once a day: a hashed project id and the versions of the `@spinajs/*` packages in use. No paths, host names or IPs. Turn it off with `SPINAJS_USAGE_DISABLED=1`, `DO_NOT_TRACK=1` or `system.usage.enabled: false`. What is sent and why: [docs/usage](docs/usage/README.md).

## Documentation

- [Getting started](docs/getting-started.md): create an app with `npm create spinajs`.
- [What is new in 4.x](docs/whats-new-4.0.md): the manifest build, validation from types, generators, the typed client, and the path from `npm run build` to a deployed app.
- [Upgrading to 4.0](docs/upgrading/4.0.md): breaking changes and the codemod.
- [Documentation index](docs/README.md): every package, grouped by area.

## Static analysis

Run after `npm run build`: typed lint and the package checks read the built `lib/`.

```bash
npm run lint             # ESLint, one root eslint.config.mjs (cd packages/x && npm run lint for one package)
npm run deps             # dependency-cruiser: import cycles, cross-package relative imports, devDependencies in src
npm run knip             # unused and unlisted dependencies (warnings)
npm run check:packages   # publint + are-the-types-wrong on what each package publishes
```

`lint` and `deps` fail only on new findings. Existing ones are recorded in `eslint-suppressions.json`
and `.dependency-cruiser-known-violations.json`. After fixing old findings, shrink the baselines with
`npm run lint:prune` and `npm run deps:baseline`. Do not regenerate them to make a new finding pass.

`npm run lint` and `npm run lint:prune` run ESLint in three processes, one per group of packages by first
letter (`scripts/lint.mjs`), because the TypeScript programs of every package together do not fit one
8 GB heap. When one group grows past its heap, move a letter boundary in `LINT_GROUPS`. Naming files
(`npm run lint -- packages/x`) lints them in one process.

## Manifest generators

Each generator reads `app.manifest.json` (built by `spinajs build`) and is a thin `spinajs` command over a pure function.
The generator packages are optional peers of `@spinajs/cli`: install the one you use.

| Command | Package | Output |
| --- | --- | --- |
| `spinajs generate:openapi` | [@spinajs/openapi](packages/openapi) | OpenAPI 3.1 document (`openapi.json`) |
| `spinajs generate:asyncapi` | [@spinajs/asyncapi](packages/asyncapi) | AsyncAPI 3.0 document for socket commands and queue messages |
| `spinajs generate:client` | [@spinajs/client](packages/client) | typed HTTP and socket client |
| `spinajs generate:config-types` | [@spinajs/compiler](packages/compiler) | `ConfigPaths` declarations (`src/spinajs-config.d.ts`) |

## Running integration tests

The unit suites (`npm test`) never touch a real database — they run everywhere, including CI
without Docker. Tests that need a live server live under `test/integration/` and run from a
separate script, so they are opt-in.

### SQLite

No services needed; the suite creates a temporary on-disk database and removes it afterwards.

```bash
cd packages/orm-sqlite && npm run test:integration
```

### MySQL

Start the container first. Every compose service sits behind the `test` profile, so a bare
`docker compose up` starts nothing:

```bash
docker compose --profile test up -d mysql

# wait for the healthcheck to go green
docker compose ps

cd packages/orm-mysql && npm run test:integration
```

Tear down with `docker compose --profile test down` (add `-v` to drop the data volume too).

The container publishes MySQL on host port **13306**, deliberately not 3306, so it cannot
collide with a MySQL already installed on the machine. It creates the `test` and `test-2`
schemas the suites expect.

`ORM_TEST_MYSQL_PORT` moves both sides at once — the published port and every suite that
connects to it — so change it there rather than in the compose file. The port was 3900 until
that turned out to sit inside a range Windows reserves for Hyper-V dynamic ports, where Docker
cannot bind at all without elevation; `netsh interface ipv4 show excludedportrange protocol=tcp`
lists them, and on Windows most of 2646-4244 is unusable.

#### Environment

The MySQL integration suite reads these, falling back to the compose defaults:

| Variable | Default |
| --- | --- |
| `ORM_TEST_MYSQL_HOST` | `127.0.0.1` |
| `ORM_TEST_MYSQL_PORT` | `13306` |
| `ORM_TEST_MYSQL_USER` | `root` |
| `ORM_TEST_MYSQL_PASSWORD` | `root` |
| `ORM_TEST_MYSQL_DATABASE` | `test` |
| `ORM_TEST_MYSQL_CONTAINER` | `spinajs-orm-test-mysql` |

The suite deliberately configures a `PoolLimit` of 2. That is what makes the
connection-release test meaningful: if a transaction ever failed to return its pooled
connection, the loop would exhaust the pool and hang rather than passing quietly.

**The suite restarts the container mid-run.** `MySQL integration - orm-infra > the pool
recovers after the server restarts` runs `docker restart $ORM_TEST_MYSQL_CONTAINER`, so do not
point the suite at a database you care about.

It restarts by container *name* rather than with `docker compose restart`, on purpose: compose
only touches containers labelled with the project it derives from the current directory, so run
from a git worktree — or any directory whose basename differs from the one that started the
container — `docker compose --profile test restart mysql` matches nothing, prints nothing and
**exits 0**. The restart silently does not happen. The test also asserts that MySQL's `Uptime`
went *down*, so it cannot pass without a real restart.

### PostgreSQL

```bash
docker compose --profile test up -d postgres
cd packages/orm-postgres && npm run test:integration
```

Port **15432** (`ORM_TEST_POSTGRES_PORT`). Settings and isolation: [packages/orm-postgres/README.md](packages/orm-postgres/README.md#running-integration-tests).
### ActiveMQ ( queue transport )

```bash
docker compose --profile test up -d activemq
node scripts/docker/activemq/stomp-probe.mjs   # prints CONNECTED

cd packages/queue-stomp-transport && npm run test:integration
```

ActiveMQ Classic 6.1 with the scheduler enabled ( needed for retry backoff and `ScheduleDelay` ), auth on
( `spinajs` / `spinajs` ), WebSocket STOMP on `127.0.0.1:61614` and the web console on `127.0.0.1:8161`
( `admin` / `admin` ). Config: `scripts/docker/activemq/activemq.xml`. Both ports are published on
`127.0.0.1` only; `QUEUE_TEST_STOMP_WS_PORT` / `QUEUE_TEST_ACTIVEMQ_CONSOLE_PORT` move them.

Without a broker the suite skips itself. With `QUEUE_IT_REQUIRE_BROKER=1` a missing broker fails the run.

| Variable | Default |
| --- | --- |
| `QUEUE_IT_STOMP_URL` | `ws://127.0.0.1:61614/ws` |
| `QUEUE_IT_STOMP_LOGIN` | `spinajs` |
| `QUEUE_IT_STOMP_PASSWORD` | `spinajs` |
| `QUEUE_IT_ACTIVEMQ_CONTAINER` | `spinajs-queue-test-activemq` |
| `QUEUE_IT_REQUIRE_BROKER` | unset |

**The suite stops and restarts the broker container** ( `docker stop|start|restart` by name ), so do
not point it at a broker you care about.

## Support and enterprise

Spinajs is built and maintained by [Coderush](mailto:spinajs@coderush.pl). For companies that run Spinajs in
production, Coderush offers:

- **Enterprise support:** guaranteed response times, help with upgrades and migrations, architecture
  and code reviews.
- **Consulting and team augmentation:** Spinajs engineers who join your team for a project.
- **Training:** workshops and courses for teams.

Contact: [spinajs@coderush.pl](mailto:spinajs@coderush.pl).

## License

Spinajs is [MIT licensed](LICENSE).
