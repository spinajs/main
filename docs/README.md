# SpinaJS documentation

One folder per package under `docs/`. Each package page lists its features and links to the detail pages.

## Start here

| Page | What it covers |
| --- | --- |
| [Getting started](getting-started.md) | `npm create spinajs`, the templates, the build and doctor loop, your first route, deploying |
| [From build to a running app](build-to-running-app.md) | Compile, build the manifest, turn it on, run; `off`, `prefer` or `require`; when to build again; the CI steps |
| [What is new in 4.0](whats-new-4.0.md) | The manifest build, doctor, validation from types, generators, the typed client, socket contracts, testing, workflows; known limits |
| [Using the docs with AI agents](ai-agents.md) | `llms.txt`, Markdown pages and the `@spinajs/docs-mcp` MCP server for Claude Code, VS Code and Cursor |
| [Migrating to SpinaJS](migrating/README.md) | From Express or NestJS: concept map, first route, moving one router at a time |
| [Integrations](integrations/README.md) | Tools a SaaS team already runs: spinajs packages and recipes for the rest |
| [Examples](examples/README.md) | One short sample per part, and a REST API with the ORM end to end |

## Recipes

| Page | What it covers |
| --- | --- |
| [Recipes](recipes/README.md) | Application features built from several packages, end to end: a REST API, sign-in, multi-tenancy, jobs and schedules, uploads to S3, templated emails, logs and traces, live updates, caching, tests, deploying, audit trails |

## Build, manifest and tooling

| Package | What it covers | Kind |
| --- | --- | --- |
| [`create-spinajs`](create-spinajs/README.md) | `npm create spinajs`: options, templates, versions, package managers | Tooling |
| [`@spinajs/cli`](cli/README.md) | The `spinajs` bin, commands, `build`, generators; [every command and option](cli/08-command-reference.md) | Tooling |
| [`@spinajs/compiler`](compiler/README.md) | The analyzer that writes the manifest; [spinajs doctor](compiler/doctor.md) | Tooling |
| [`@spinajs/manifest`](manifest/README.md) | Manifest types and runtime, modes, bundles; [manifest diff and CI](manifest/diff-and-ci.md); [deploying](manifest/deploying.md); [production checklist](manifest/production-checklist.md) | Tooling |
| [`@spinajs/compiler-api`](compiler-api/README.md) | The contract of a compiler plugin: `defineCompilerPlugin`, the plugin and context types, the section table; the doctor and schema types the compiler uses | Contracts |
| [`@spinajs/codemods`](codemods/README.md) | Rewrites a 3.x application to 4.x with `spinajs upgrade`; write your own transforms | Tooling |
| [`@spinajs/client`](client/README.md) | Generated typed HTTP client | Tooling |
| [`@spinajs/openapi`](openapi/README.md) | OpenAPI 3.1 from the manifest | Tooling |
| [`@spinajs/asyncapi`](asyncapi/README.md) | AsyncAPI 3.0 from the manifest | Tooling |
| [`@spinajs/testing`](testing/README.md) | `createTestApp`, `useTestApp`, contract tests | Tooling |
| [`@spinajs/testing-orm`](testing-orm/README.md) | Databases and data for ORM tests | Tooling |
| [`@spinajs/orm-conformance`](orm-conformance/README.md) | Differential tests: one corpus of ORM cases runs on every database target | Tooling |
| [`@spinajs/eslint-plugin-orm`](eslint-plugin-orm/README.md) | ESLint rules for the ORM | Tooling |
| [`@spinajs/simulation`](simulation/README.md) | Runs the loop-driven engines under a seeded scheduler | Tooling |

## Core

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/di`](di/README.md) | Dependency injection container | Core |
| [`@spinajs/configuration`](configuration/README.md) | Config files, sources, typed paths | Core |
| [`@spinajs/configuration-common`](configuration-common/README.md) | Shared configuration contracts and templating | Contracts |
| [`@spinajs/validation`](validation/README.md) | Ajv validation, `@Schema`, [DTO constraints with JSDoc tags](validation/09-dto-constraints-jsdoc.md) | Core |
| [`@spinajs/exceptions`](exceptions/README.md) | Shared exception classes | Contracts |
| [`@spinajs/reflection`](reflection/README.md) | Loading classes from directories | Core |
| [`@spinajs/hooks`](hooks/README.md) | Action hooks | Core |
| [`@spinajs/util`](util/README.md) | Shared utilities | Core |
| [`@spinajs/threading`](threading/README.md) | Mutex, critical section, rate limit | Core |
| [`@spinajs/tenancy`](tenancy/README.md) | Tenant scope, tenant registry, entering a tenant, running code for every tenant | Core |
| [`@spinajs/idempotency`](idempotency/README.md) | Run a call once per key, replay its reply, take over a dead replica's claim | Core |
| [`@spinajs/idempotency-scheduler`](idempotency-scheduler/README.md) | The builtin `idempotency.sweep` schedule: deletes expired idempotency replies and abandoned claims | Integration |
| [`@spinajs/cache`](cache/README.md) | Named caches whose entries live while the versions of their tags do | Core |
| [`@spinajs/cache-redis`](cache-redis/README.md) | Redis store for `@spinajs/cache`, tag versions checked in the read's own round trip | Driver |
| [`@spinajs/cache-orm`](cache-orm/README.md) | Query cache of the ORM: `readSet()`, `cacheTags()` and `cacheKey()` on select builders | Integration |
| [`@spinajs/tenancy-cache`](tenancy-cache/README.md) | The tenant in every cache key; nothing cached across all tenants | Integration |
| [`@spinajs/intl`](intl/README.md) | Translations | Core |
| [`@spinajs/internal-logger`](internal-logger/README.md) | Logger for code that runs before the real one | Core |
| [`@spinajs/replay`](replay/README.md) | Would a logged computation answer the same if it ran again at the instant it was made: rebuilt records, unprovable inputs, a `faithful`, `divergent` or `unreplayable` verdict | Core |
| [`@spinajs/replay-orm`](replay-orm/README.md) | The past state of ORM models for a replay, read from their row history; the command `spinajs replay` | Integration |

## HTTP and sockets

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/http`](http/README.md) | HTTP server, controllers, [route arguments](http/04-route-arguments.md), [error handling](http/11-error-handling.md) | Core |
| [`@spinajs/audit-http`](audit-http/README.md) | The `Audit` route middleware: an audit trail event per request | Integration |
| [`@spinajs/http-swagger`](http-swagger/README.md) | Runtime OpenAPI document and Swagger UI | Integration |
| [`@spinajs/http-bot`](http-bot/README.md) | Bot verification | Integration |
| [`@spinajs/http-lazy-file-uploader`](http-lazy-file-uploader/README.md) | Deferred file copy | Integration |
| [`@spinajs/upload`](upload/README.md) | Resumable chunked uploads | Core |
| [`@spinajs/http-socket`](http-socket/README.md) | WebSocket server | Core |
| [`@spinajs/http-socket-common`](http-socket-common/README.md) | Wire protocol and [typed contracts](http-socket-common/06-typed-contracts.md) | Contracts |
| [`@spinajs/http-socket-client`](http-socket-client/README.md) | Socket client | Core |
| [`@spinajs/http-socket-example`](http-socket-example/README.md) | A runnable notes server and client, with a bundle recipe | Example |
| [`@spinajs/intl-http`](intl-http/README.md) | Per-request language | Integration |
| [`@spinajs/tenancy-http`](tenancy-http/README.md) | Tenant of a request or socket connection, `TenantMiddleware`, tenant route decorators | Integration |
| [`@spinajs/cache-http`](cache-http/README.md) | Response cache: `@ResponseCache` keeps the JSON reply of a GET route per principal | Integration |

## Data and storage

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/orm`](orm/README.md) | ORM core | Core |
| [`orm-sql`](orm-sql/README.md) | SQL layer the drivers build on | Core |
| [`orm-sqlite`](orm-sqlite/README.md), [`orm-mysql`](orm-mysql/README.md), [`orm-postgres`](orm-postgres/README.md), [`orm-mssql`](orm-mssql/README.md), [`orm-pglite`](orm-pglite/README.md) | SQL drivers; `orm-pglite` runs PostgreSQL inside the process, for tests and local development | Driver |
| [`@spinajs/orm-cli`](orm-cli/README.md) | Migration commands | Tooling |
| [`@spinajs/orm-http`](orm-http/README.md) | Route arguments that load models | Integration |
| [`@spinajs/orm-threading`](orm-threading/README.md) | Database-backed mutex | Integration |
| [`@spinajs/tenancy-orm`](tenancy-orm/README.md) | Tenant rows in the ORM (`@Tenant()` models), the tenants table and its registry; confine the rows of a tenant | Integration |
| [`@spinajs/intl-orm`](intl-orm/README.md) | Per-language column values | Integration |
| [`configuration-db-source`](configuration-db-source/README.md) | Database-stored configuration | Driver |
| [`configuration-http`](configuration-http/README.md) | HTTP API of the database-stored configuration | Integration |
| [`@spinajs/fs`](fs/README.md) | File system abstraction | Core |
| [`fs-s3`](fs-s3/README.md), [`fs-ftp`](fs-ftp/README.md), [`fs-onedrive`](fs-onedrive/README.md) | File system providers | Driver |
| [`configuration-fs-protocol`](configuration-fs-protocol/README.md), [`configuration-aws-secretmanager-protocol`](configuration-aws-secretmanager-protocol/README.md) | Configuration value protocols | Driver |

## Authentication and authorization

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/authn`](authn/README.md) | Authentication core | Core |
| [`authn-session`](authn-session/README.md) | Server-side sessions: issue, restore, rotate and revoke | Core |
| [`authn-token`](authn-token/README.md), [`authn-local`](authn-local/README.md), [`authn-keys`](authn-keys/README.md), [`authn-oidc`](authn-oidc/README.md), [`authn-totp`](authn-totp/README.md), [`authn-webauthn`](authn-webauthn/README.md), [`authn-orm`](authn-orm/README.md) | Strategies and stores | Driver |
| [`authn-http`](authn-http/README.md) | The HTTP layer of authentication: the caller of every request, route guards, login routes | Integration |
| [`authn-cache`](authn-cache/README.md) | Credential changes carried between processes on the tag bus of `@spinajs/cache` | Integration |
| [`authn-testing`](authn-testing/README.md) | The authentication test kit | Tooling |
| [`@spinajs/principal`](principal/README.md) | Who is calling: the `Principal` type, `SYSTEM` and `UNATTENDED`, principal keys and guards | Contracts |
| [`session-provider-db`](session-provider-db/README.md), [`session-provider-redis`](session-provider-redis/README.md), [`session-provider-dynamodb`](session-provider-dynamodb/README.md) | Session stores | Driver |
| [`@spinajs/authz`](authz/README.md) | Authorization core | Core |
| [`authz-rbac`](authz-rbac/README.md), [`authz-abac`](authz-abac/README.md), [`authz-rebac`](authz-rebac/README.md) | Access models | Core |
| [`authz-http`](authz-http/README.md), [`authz-http-admin`](authz-http-admin/README.md), [`authz-orm`](authz-orm/README.md), [`authz-fs`](authz-fs/README.md), [`authz-queue`](authz-queue/README.md), [`authz-cache`](authz-cache/README.md) | Integrations | Integration |
| [`authz-ir`](authz-ir/README.md) | The policy IR: one JSON form of an app's whole authorization policy | Core |
| [`authz-replay`](authz-replay/README.md) | Replays a logged authorization decision as of its instant; records the history it needs | Integration |
| [`authz-testing`](authz-testing/README.md), [`authz-convert`](authz-convert/README.md), [`authz-verify`](authz-verify/README.md), [`eslint-plugin-authz`](eslint-plugin-authz/README.md) | Test kit, `rbac.*` config converter, policy assertions, lint rules | Tooling |
| [`users`](users/README.md), [`teams`](teams/README.md) | User accounts, teams and groups | Core |
| [`users-http`](users-http/README.md), [`teams-http`](teams-http/README.md) | HTTP APIs of user accounts, teams and groups | Integration |

## Audit trail

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/audit`](audit/README.md) | One event shape, named trails, write modes, masking, reading and erasure; [limits](audit/09-limits.md) | Core |
| [`@spinajs/audit-orm`](audit-orm/README.md) | Trail tables, `Model.audit()`, retention, [shipping](audit/06-shipping.md), [sealing and `spinajs audit:verify`](audit/07-integrity-and-verification.md) | Integration |
| [`@spinajs/audit-authn`](audit-authn/README.md) | Authentication events of `@spinajs/authn` as `security` events of a trail; the hashed `security` log trail | Integration |
| [`@spinajs/audit-fs`](audit-fs/README.md) | File actions of `@spinajs/fs` providers in the audit trail | Integration |
| [`@spinajs/audit-scheduler`](audit-scheduler/README.md) | What operators do to the scheduler, and how its runs end, in the audit trail | Integration |
| [`@spinajs/audit-workflow`](audit-workflow/README.md) | What happens to workflow instances and their steps, in the audit trail | Integration |
| [`@spinajs/orm-history`](orm-history/README.md) | Row history of ORM models in an audit trail: `@History()`, `audit.data.rules`, `Model.history()`, `asOf` and erasure | Integration |
| [`@spinajs/compliance`](compliance/README.md) | Compliance evidence from the manifest: who can access what, entry points and their access, the personal data map | Tooling |
| [`@spinajs/privacy`](privacy/README.md) | Personal data of ORM models: `@PersonalData`, `@DataSubject` and the personal-data registry | Integration |

## Messaging, email and templates

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/queue`](queue/README.md) | Queue abstraction | Core |
| [`queue-amqp-transport`](queue-amqp-transport/README.md), [`queue-sqs-transport`](queue-sqs-transport/README.md), [`queue-stomp-transport`](queue-stomp-transport/README.md) | Transports | Driver |
| [`queue-http-progress`](queue-http-progress/README.md), [`queue-templates-pdf`](queue-templates-pdf/README.md) | Job progress route, PDF job | Integration |
| [`@spinajs/email`](email/README.md) | Sending mail | Core |
| [`email-smtp-transport`](email-smtp-transport/README.md) | SMTP transport | Driver |
| [`email-verification`](email-verification/README.md) | Address checks | Core |
| [`email-verification-orm`](email-verification-orm/README.md), [`email-verification-redis`](email-verification-redis/README.md), [`email-verification-dynamodb`](email-verification-dynamodb/README.md) | Address check stores | Driver |
| [`@spinajs/templates`](templates/README.md) | Template service | Core |
| [`templates-pug`](templates-pug/README.md), [`templates-handlebars`](templates-handlebars/README.md), [`templates-csv`](templates-csv/README.md), [`templates-xlsx`](templates-xlsx/README.md), [`templates-puppeteer`](templates-puppeteer/README.md), [`templates-pdf`](templates-pdf/README.md), [`templates-image`](templates-image/README.md), [`template-mjml`](template-mjml/README.md) | Renderers | Driver |

## Background work

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/scheduler`](scheduler/README.md) | Recurring and manual jobs on the app database, one run per occurrence across replicas; tracked runs with steps, retries and [recipes](scheduler/recipes/README.md) | Core |
| [`@spinajs/scheduler-http`](scheduler-http/README.md) | HTTP API of the scheduler: list, start, cancel, retry and pause runs, with live updates | Integration |
| [`@spinajs/durable`](durable/README.md) | The durability kernel under the scheduler, workflows, the queue outbox and idempotency: clock seam, database time, retry backoff, lease heartbeat, step replay, fenced row lease, fault points | Core |
| [`@spinajs/workflow`](workflow/README.md) | Durable workflows: journaled steps, timers, signals, sagas, `ctx.emit`; [guarantees](workflow/05-operations.md#guarantees) | Core |
| [`@spinajs/workflow-http`](workflow-http/README.md) | HTTP API to list, inspect, start, signal, cancel and retry workflow instances | Integration |
| [`@spinajs/authz-workflow`](authz-workflow/README.md) | Authorizes permissioned workflow signals with `@spinajs/authz` | Integration |

## Observability and platform

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/log`](log/README.md) | Logging | Core |
| [`log-common`](log-common/README.md) | Browser-safe logging contracts: the `Log` and `LogTarget` base classes, levels, entries, filters | Contracts |
| [`log-otlp`](log-otlp/README.md), [`log-source-graphana-loki`](log-source-graphana-loki/README.md) | Log targets | Driver |
| [`@spinajs/telemetry`](telemetry/README.md) | Metrics and tracing | Core |
| [`telemetry-common`](telemetry-common/README.md) | The Prometheus metric layer: the `Metrics` singleton and `defineMetrics()` | Contracts |
| [`telemetry-otel`](telemetry-otel/README.md) | OpenTelemetry trace export | Driver |
| [`@spinajs/usage`](usage/README.md) | Anonymous usage ping: which @spinajs packages a project runs (opt-out) | Core |
| [`@spinajs/tracing`](tracing/README.md) | OpenTelemetry bootstrap; span attribute keys | Core |
| [`@spinajs/tenancy-tracing`](tenancy-tracing/README.md) | The tenant of the current scope on every span | Integration |
| [`@spinajs/electron`](electron/README.md) | Services in the Electron main process | Core |
