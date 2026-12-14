# SpinaJS documentation

One folder per package under `docs/`. Each package page lists its features and links to the detail pages.

## Start here

| Page | What it covers |
| --- | --- |
| [Getting started](getting-started.md) | `npm create spinajs`, the templates, the build and doctor loop, your first route, deploying |
| [What is new in 4.x](whats-new-4.0.md) | The manifest build, doctor, validation from types, generators, the typed client, testing; the path from `npm run build` to a deployed app; `off`, `prefer` or `require` |
| [Upgrading to 4.0](upgrading/4.0.md) | Breaking changes (ESM, Node 22, `lib/` paths, problem+json, config arrays) and the codemod |
| [Using the docs with AI agents](ai-agents.md) | `llms.txt`, Markdown pages and the `@spinajs/docs-mcp` MCP server for Claude Code, VS Code and Cursor |
| [Migrating to SpinaJS](migrating/README.md) | From Express or NestJS: concept map, first route, moving one router at a time |
| [Integrations](integrations/README.md) | Tools a SaaS team already runs: spinajs packages and recipes for the rest |
| [Examples](examples/README.md) | One short sample per part, and a REST API with the ORM end to end |

## Recipes

| Page | What it covers |
| --- | --- |
| [Recipes](recipes/README.md) | Application features built from several packages, end to end: a REST API, sign-in, multi-tenancy, jobs and schedules, uploads to S3, templated emails, logs and traces, live updates, caching, tests, deploying, audit trails |

## Build, manifest and tooling

| Package | What it covers |
| --- | --- |
| [`create-spinajs`](create-spinajs/README.md) | `npm create spinajs`: options, templates, versions, package managers |
| [`@spinajs/cli`](cli/README.md) | The `spinajs` bin, commands, `build`, generators; [every command and option](cli/08-command-reference.md) |
| [`@spinajs/compiler`](compiler/README.md) | The analyzer that writes the manifest; [spinajs doctor](compiler/doctor.md) |
| [`@spinajs/manifest`](manifest/README.md) | Manifest types and runtime, modes, bundles; [manifest diff and CI](manifest/diff-and-ci.md); [deploying](manifest/deploying.md); [production checklist](manifest/production-checklist.md) |
| [`@spinajs/compiler-api`](compiler-api/README.md) | The contract of a compiler plugin: `defineCompilerPlugin`, the plugin and context types, the section table; the doctor and schema types the compiler uses |
| [`@spinajs/client`](client/README.md) | Generated typed HTTP client |
| [`@spinajs/openapi`](openapi/README.md) | OpenAPI 3.1 from the manifest |
| [`@spinajs/asyncapi`](asyncapi/README.md) | AsyncAPI 3.0 from the manifest |
| [`@spinajs/testing`](testing/README.md) | `createTestApp`, `useTestApp`, contract tests |

## Core

| Package | What it covers |
| --- | --- |
| [`@spinajs/di`](di/README.md) | Dependency injection container |
| [`@spinajs/configuration`](configuration/README.md) | Config files, sources, typed paths |
| [`@spinajs/configuration-common`](configuration-common/README.md) | Shared configuration contracts and templating |
| [`@spinajs/validation`](validation/README.md) | Ajv validation, `@Schema`, [DTO constraints with JSDoc tags](validation/09-dto-constraints-jsdoc.md) |
| [`@spinajs/exceptions`](exceptions/README.md) | Shared exception classes |
| [`@spinajs/reflection`](reflection/README.md) | Loading classes from directories |
| [`@spinajs/hooks`](hooks/README.md) | Action hooks |
| [`@spinajs/util`](util/README.md) | Shared utilities |
| [`@spinajs/threading`](threading/README.md) | Mutex, critical section, rate limit |
| [`@spinajs/tenancy`](tenancy/README.md) | Tenant scope, tenant registry, entering a tenant, running code for every tenant |
| [`@spinajs/idempotency`](idempotency/README.md) | Run a call once per key, replay its reply, take over a dead replica's claim |
| [`@spinajs/idempotency-scheduler`](idempotency-scheduler/README.md) | The builtin `idempotency.sweep` schedule: deletes expired idempotency replies and abandoned claims |
| [`@spinajs/cache`](cache/README.md) | Named caches whose entries live while the versions of their tags do |
| [`@spinajs/cache-redis`](cache-redis/README.md) | Redis store for `@spinajs/cache`, tag versions checked in the read's own round trip |
| [`@spinajs/cache-orm`](cache-orm/README.md) | Query cache of the ORM: `readSet()`, `cacheTags()` and `cacheKey()` on select builders |
| [`@spinajs/tenancy-cache`](tenancy-cache/README.md) | The tenant in every cache key; nothing cached across all tenants |
| [`@spinajs/intl`](intl/README.md) | Translations |
| [`@spinajs/internal-logger`](internal-logger/README.md) | Logger for code that runs before the real one |

## HTTP and sockets

| Package | What it covers |
| --- | --- |
| [`@spinajs/http`](http/README.md) | HTTP server, controllers, [route arguments](http/04-route-arguments.md), [error handling](http/11-error-handling.md) |
| [`@spinajs/audit-http`](audit-http/01-audit.md) | The `Audit` route middleware: an audit trail event per request |
| [`@spinajs/http-swagger`](http-swagger/README.md) | Runtime OpenAPI document and Swagger UI |
| [`@spinajs/http-bot`](http-bot/README.md) | Bot verification |
| [`@spinajs/http-lazy-file-uploader`](http-lazy-file-uploader/README.md) | Deferred file copy |
| [`@spinajs/upload`](upload/README.md) | Resumable chunked uploads |
| [`@spinajs/http-socket`](http-socket/README.md) | WebSocket server |
| [`@spinajs/http-socket-common`](http-socket-common/README.md) | Wire protocol and [typed contracts](http-socket-common/06-typed-contracts.md) |
| [`@spinajs/http-socket-client`](http-socket-client/README.md) | Socket client |
| [`@spinajs/http-socket-example`](http-socket-example/README.md) | A runnable notes server and client, with a bundle recipe |
| [`@spinajs/intl-http`](intl-http/README.md) | Per-request language |
| [`@spinajs/tenancy-http`](tenancy-http/README.md) | Tenant of a request or socket connection, `TenantMiddleware`, tenant route decorators |
| [`@spinajs/cache-http`](cache-http/README.md) | Response cache: `@ResponseCache` keeps the JSON reply of a GET route per principal |

## Data and storage

| Package | What it covers |
| --- | --- |
| [`@spinajs/orm`](orm/README.md) | ORM core |
| [`orm-sql`](orm-sql/README.md), [`orm-sqlite`](orm-sqlite/README.md), [`orm-mysql`](orm-mysql/README.md), [`orm-postgres`](orm-postgres/README.md), [`orm-mssql`](orm-mssql/README.md) | SQL layer and drivers |
| [`@spinajs/orm-cli`](orm-cli/README.md) | Migration commands |
| [`@spinajs/orm-http`](orm-http/README.md) | Route arguments that load models |
| [`@spinajs/orm-threading`](orm-threading/README.md) | Database-backed mutex |
| [`@spinajs/tenancy-orm`](tenancy-orm/README.md) | Tenant rows in the ORM (`@Tenant()` models), the tenants table and its registry |
| [`@spinajs/intl-orm`](intl-orm/README.md) | Per-language column values |
| [`@spinajs/tenancy-orm`](tenancy-orm/README.md) | Confine the rows of a tenant in the ORM |
| [`configuration-db-source`](configuration-db-source/README.md), [`configuration-http`](configuration-http/README.md) | Database-stored configuration and its HTTP API |
| [`@spinajs/fs`](fs/README.md), [`fs-s3`](fs-s3/README.md), [`fs-ftp`](fs-ftp/README.md), [`fs-onedrive`](fs-onedrive/README.md) | File system abstraction and providers |
| [`configuration-fs-protocol`](configuration-fs-protocol/README.md), [`configuration-aws-secretmanager-protocol`](configuration-aws-secretmanager-protocol/README.md) | Configuration value protocols |

## Authentication and authorization

| Package | What it covers |
| --- | --- |
| [`@spinajs/authn`](authn/README.md) | Authentication core |
| [`authn-http`](authn-http/README.md), [`authn-session`](authn-session/README.md), [`authn-token`](authn-token/README.md), [`authn-local`](authn-local/README.md), [`authn-keys`](authn-keys/README.md), [`authn-oidc`](authn-oidc/README.md), [`authn-totp`](authn-totp/README.md), [`authn-webauthn`](authn-webauthn/README.md), [`authn-orm`](authn-orm/README.md), [`authn-cache`](authn-cache/README.md), [`authn-testing`](authn-testing/README.md) | Strategies, sessions, stores and the test kit |
| [`session-provider-db`](session-provider-db/README.md), [`session-provider-redis`](session-provider-redis/README.md), [`session-provider-dynamodb`](session-provider-dynamodb/README.md) | Session stores |
| [`@spinajs/authz`](authz/README.md) | Authorization core |
| [`authz-rbac`](authz-rbac/README.md), [`authz-abac`](authz-abac/README.md), [`authz-rebac`](authz-rebac/README.md) | Access models |
| [`authz-http`](authz-http/README.md), [`authz-http-admin`](authz-http-admin/README.md), [`authz-orm`](authz-orm/README.md), [`authz-fs`](authz-fs/README.md), [`authz-queue`](authz-queue/README.md), [`authz-cache`](authz-cache/README.md), [`authz-testing`](authz-testing/README.md), [`authz-convert`](authz-convert/README.md), [`authz-ir`](authz-ir/README.md), [`authz-verify`](authz-verify/README.md), [`eslint-plugin-authz`](eslint-plugin-authz/README.md) | Integrations, tooling and the 2.x converter |
| [`users`](users/README.md), [`users-http`](users-http/README.md), [`teams`](teams/README.md), [`teams-http`](teams-http/README.md) | User accounts, teams and groups |

## Audit trail

| Package | What it covers |
| --- | --- |
| [`@spinajs/audit`](audit/README.md) | One event shape, named trails, write modes, masking, reading and erasure; [limits](audit/09-limits.md) |
| [`@spinajs/audit-orm`](audit/01-trails-and-guarantees.md#tables) | Trail tables, `Model.audit()`, retention, [shipping](audit/06-shipping.md), [sealing and `spinajs audit:verify`](audit/07-integrity-and-verification.md) |
| [`@spinajs/audit-authn`](audit/05-authn.md) | Authentication events of `@spinajs/authn` as `security` events of a trail; the hashed `security` log trail |
| [`@spinajs/orm-history`](orm-history/README.md) | Row history of ORM models in an audit trail: `@History()`, `audit.data.rules`, `Model.history()`, `asOf` and erasure |

## Messaging, email and templates

| Package | What it covers |
| --- | --- |
| [`@spinajs/queue`](queue/README.md) | Queue abstraction |
| [`queue-amqp-transport`](queue-amqp-transport/README.md), [`queue-sqs-transport`](queue-sqs-transport/README.md), [`queue-stomp-transport`](queue-stomp-transport/README.md) | Transports |
| [`queue-http-progress`](queue-http-progress/README.md), [`queue-templates-pdf`](queue-templates-pdf/README.md) | Job progress route, PDF job |
| [`@spinajs/email`](email/README.md), [`email-smtp-transport`](email-smtp-transport/README.md) | Sending mail |
| [`email-verification`](email-verification/README.md), [`email-verification-orm`](email-verification-orm/README.md), [`email-verification-redis`](email-verification-redis/README.md), [`email-verification-dynamodb`](email-verification-dynamodb/README.md) | Address checks and stores |
| [`@spinajs/templates`](templates/README.md) | Template service |
| [`templates-pug`](templates-pug/README.md), [`templates-handlebars`](templates-handlebars/README.md), [`templates-csv`](templates-csv/README.md), [`templates-xlsx`](templates-xlsx/README.md), [`templates-puppeteer`](templates-puppeteer/README.md), [`templates-pdf`](templates-pdf/README.md), [`templates-image`](templates-image/README.md), [`template-mjml`](template-mjml/README.md) | Renderers |

## Background work

| Package | What it covers |
| --- | --- |
| [`@spinajs/scheduler`](scheduler/README.md) | Recurring and manual jobs on the app database, one run per occurrence across replicas; tracked runs with steps, retries and [recipes](scheduler/recipes/README.md) |
| [`@spinajs/durable`](durable/README.md) | The durability kernel the scheduler builds on: clock seam, database time, retry backoff, lease heartbeat, step replay, fenced row lease, fault points |
| [`@spinajs/workflow`](workflow/README.md) | Durable workflows: journaled steps, timers, signals, sagas, `ctx.emit`; [guarantees](workflow/05-operations.md#guarantees) |
| [`@spinajs/workflow-http`](workflow-http/README.md) | HTTP API to list, inspect, start, signal, cancel and retry workflow instances |
| [`@spinajs/authz-workflow`](authz-workflow/README.md) | Authorizes permissioned workflow signals with `@spinajs/authz` |

## Observability and platform

| Package | What it covers |
| --- | --- |
| [`@spinajs/log`](log/README.md), [`log-common`](log-common/README.md), [`log-otlp`](log-otlp/README.md), [`log-source-graphana-loki`](log-source-graphana-loki/README.md) | Logging and targets |
| [`@spinajs/telemetry`](telemetry/README.md), [`telemetry-common`](telemetry-common/README.md), [`telemetry-otel`](telemetry-otel/README.md) | Metrics and tracing |
| [`@spinajs/usage`](usage/README.md) | Anonymous usage ping: which @spinajs packages a project runs (opt-out) |
| [`@spinajs/tracing`](tracing/README.md) | OpenTelemetry bootstrap; span attribute keys |
| [`@spinajs/tenancy-tracing`](tenancy-tracing/README.md) | The tenant of the current scope on every span |
| [`@spinajs/electron`](electron/README.md) | Services in the Electron main process |
