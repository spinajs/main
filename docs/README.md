# SpinaJS documentation

**Everything SpinaJS does. Find it, read it, run it.**

SpinaJS is a TypeScript framework for Node.js backends. Every package has a page that says what it does and how to use it. Start with a guide, or pick a package by area.

## Start here

**Three ways in.**

| Page | What it covers |
| --- | --- |
| [Getting started](getting-started.md) | Create an app with `npm create spinajs`, run it, read its first route, check it and test it |
| [Project layout](project-layout.md) | What each file of a new app is for, which folders the framework loads, where new code goes |
| [Core concepts](core-concepts.md) | The container, configuration, decorators and the manifest, and how errors become HTTP answers |
| [From build to a running app](build-to-running-app.md) | Compile, build the manifest, turn it on, run; which mode to pick, when to build again, the CI steps |
| [Tooling](tooling.md) | The tools that create, build, check, lint and test an app, with a CI workflow |
| [Migrating to SpinaJS](migrating/README.md) | From Express or NestJS: concept map, first route, moving one router at a time |
| [Integrations](integrations/README.md) | Tools a SaaS team already runs: SpinaJS packages, and recipes for the rest |
| [Examples](examples/README.md) | One short sample per part, and a REST API with the ORM end to end |
| [Using the docs with AI agents](ai-agents.md) | `llms.txt`, Markdown pages and the `@spinajs/docs-mcp` server for Claude Code, VS Code and Cursor |

### Getting started

Create an app with `npm create spinajs`, run it, read its first route and check it with doctor.

- [Create a project](getting-started.md#create-a-project)
- [Your first route](getting-started.md#your-first-route)
- [Run it](getting-started.md#run-it)
- [Project layout](project-layout.md)

### Core concepts

The ideas behind every app: container, configuration, decorators, manifest and errors.

- [Dependency injection](core-concepts.md#dependency-injection)
- [Configuration](core-concepts.md#configuration)
- [Decorators and the manifest](core-concepts.md#decorators-and-the-manifest)
- [Errors and problem+json](core-concepts.md#errors-and-problemjson)

### Examples

Short samples of each part of the framework, and a map of how the parts fit together.

- [How SpinaJS fits together](examples/README.md#how-spinajs-fits-together)
- [REST API with the ORM](examples/00-rest-api-with-the-orm.md)
- [Scheduled task](examples/08-scheduled-task.md)
- [Testing an app](examples/12-testing-an-app.md)

## What's new

One page per minor release, newest first.

- [What is new in 4.0](whats-new-4.0.md): the manifest build, validation from types, generators and the typed client

## Guides

Pages about shipping an app. Each one lives in the folder of the package it belongs to.

| Page | What it covers |
| --- | --- |
| [Deploying a manifest-built app](manifest/deploying.md) | Image build, environment variables, one-file bundles, probes, shutdown, troubleshooting |
| [Production checklist](manifest/production-checklist.md) | Ten checks before the first deploy, each with the page that explains why |
| [Runtime modes](manifest/04-runtime-modes.md) | `off`, `prefer` and `require`: where the mode is read and what changes in an app |
| [Manifest diff and CI](manifest/diff-and-ci.md) | Compare two builds and fail a pull request on a breaking change |

## Recipes

| Page | What it covers |
| --- | --- |
| [Recipes](recipes/README.md) | Application features built from several packages, end to end: a REST API, sign-in, multi-tenancy, jobs and schedules, uploads to S3, templated emails, logs and traces, live updates, caching, tests, deploying, audit trails, custom fields |

## Build, manifest and tooling

Create an app, build its manifest, check and test it, and generate clients and documents from it.

| Package | What it covers | Kind |
| --- | --- | --- |
| [`create-spinajs`](create-spinajs/README.md) | `npm create spinajs`: writes a new app from a template and installs its dependencies | Tooling |
| [`@spinajs/cli`](cli/README.md) | The `spinajs` bin: build, doctor, generators, and commands you write yourself | Tooling |
| [`@spinajs/compiler`](compiler/README.md) | Reads your TypeScript, writes the manifest, and holds the rules of `spinajs doctor` | Tooling |
| [`@spinajs/manifest`](manifest/README.md) | The types and JSON Schema of the manifest, its readers, and the diff of two builds | Tooling |
| [`@spinajs/testing`](testing/README.md) | Boots an app for one test or suite and puts the container back afterwards | Tooling |
| [`@spinajs/client`](client/README.md) | Typed HTTP client for browsers, Node and edge runtimes, generated from the manifest | Tooling |
| [`@spinajs/openapi`](openapi/README.md) | OpenAPI 3.1 document of the HTTP routes, generated from the manifest | Tooling |
| [`@spinajs/asyncapi`](asyncapi/README.md) | AsyncAPI 3.0 document of socket commands, queue messages and workflow signals | Tooling |
| [`@spinajs/testing-orm`](testing-orm/README.md) | A fresh test database per test, model factories and a tenant isolation check | Tooling |
| [`@spinajs/eslint-plugin-orm`](eslint-plugin-orm/README.md) | ESLint rule that checks `sql` templates against your models while you edit | Tooling |
| [`@spinajs/codemods`](codemods/README.md) | Rewrites a 3.x app or package to 4.x with `spinajs upgrade` | Tooling |
| [`@spinajs/compiler-api`](compiler-api/README.md) | Types and helpers to write a compiler plugin that extends the build and the doctor | Contracts |
| [`@spinajs/orm-conformance`](orm-conformance/README.md) | Internal, not published: one corpus of ORM cases runs on every database target | Tooling |
| [`@spinajs/simulation`](simulation/README.md) | Internal, not published: runs the loop-driven engines under a seeded clock and scheduler | Tooling |

## Core

The container, configuration, and the services other packages build on.

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/di`](di/README.md) | Dependency injection container: registration, lifetimes, child containers | Core |
| [`@spinajs/configuration`](configuration/README.md) | Config files and other sources merged into one validated tree, with typed paths | Core |
| [`@spinajs/validation`](validation/README.md) | Validates data with Ajv: inline schemas, `@Schema` classes, constraints from JSDoc tags | Core |
| [`@spinajs/exceptions`](exceptions/README.md) | Shared exception classes that `@spinajs/http` turns into HTTP statuses | Contracts |
| [`@spinajs/reflection`](reflection/README.md) | Loads classes from the directories your configuration names | Core |
| [`@spinajs/cache`](cache/README.md) | Named caches with a time to live, tag invalidation and a memory store | Core |
| [`@spinajs/tenancy`](tenancy/README.md) | Tenant scope, tenant registry, entering a tenant, running code for every tenant | Core |
| [`@spinajs/intl`](intl/README.md) | Translates phrases and plurals from JSON and JS files | Core |
| [`@spinajs/hooks`](hooks/README.md) | Code that runs before, after or on failure of a named action | Core |
| [`@spinajs/util`](util/README.md) | Argument checks, async helpers, time spans, retries and other small building blocks | Core |
| [`@spinajs/redis`](redis/README.md) | Base class for a package that keeps its own Redis connection, and a fake server for its tests | Core |
| [`@spinajs/message-bus`](message-bus/README.md) | Tells every process of an application that something changed, over a transport you choose | Core |
| [`@spinajs/throttle`](throttle/README.md) | Counts attempts and requests: growing waits for logins, windows for rate limits, in memory or a shared store | Core |
| [`@spinajs/threading`](threading/README.md) | Named mutex (needs a backend such as `@spinajs/orm-threading`), critical section, rate limit | Core |
| [`@spinajs/idempotency`](idempotency/README.md) | Answers a repeated call with the stored reply of its key, for as long as it is kept | Core |
| [`@spinajs/cache-redis`](cache-redis/README.md) | Redis store for `@spinajs/cache`, shared by every process | Driver |
| [`@spinajs/cache-orm`](cache-orm/README.md) | Query cache of the ORM: `.cache()` on a select, dropped when the ORM writes its rows | Integration |
| [`@spinajs/tenancy-cache`](tenancy-cache/README.md) | Adds the current tenant to cache keys and tells every process about a changed tenant | Integration |
| [`@spinajs/idempotency-scheduler`](idempotency-scheduler/README.md) | Built-in schedule that deletes expired idempotency replies and abandoned claims | Integration |
| [`@spinajs/configuration-common`](configuration-common/README.md) | Shared configuration contracts and the `${...}` templating engine | Contracts |
| [`@spinajs/internal-logger`](internal-logger/README.md) | Logger for code that runs before the real one: buffers messages, then forwards them | Core |
| [`@spinajs/replay`](replay/README.md) | Checks whether a logged computation would answer the same if it ran again at that instant | Core |
| [`@spinajs/replay-orm`](replay-orm/README.md) | The past state of ORM models for a replay, and the `spinajs replay` command | Integration |

## HTTP and sockets

Controllers, routes, WebSockets, and the packages that plug into them.

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/http`](http/README.md) | HTTP server on Express 5: controllers, route arguments, policies, middlewares, errors | Core |
| [`@spinajs/http-socket`](http-socket/README.md) | WebSocket server on socket.io: commands, events and stream replies in socket controllers | Core |
| [`@spinajs/http-socket-client`](http-socket-client/README.md) | Typed socket client for browsers and Node, with reconnects and an outbox | Core |
| [`@spinajs/http-socket-common`](http-socket-common/README.md) | Wire protocol and typed contracts shared by the socket server and client | Contracts |
| [`@spinajs/http-swagger`](http-swagger/README.md) | OpenAPI document of the loaded controllers, served with a Swagger UI page | Integration |
| [`@spinajs/upload`](upload/README.md) | Resumable chunked uploads, with a SHA-256 check of every part | Core |
| [`@spinajs/cache-http`](cache-http/README.md) | Response cache: `@ResponseCache` keeps the JSON reply of a GET route, per principal by default | Integration |
| [`@spinajs/tenancy-http`](tenancy-http/README.md) | Finds the tenant of a request or socket connection and sets the tenant scope | Integration |
| [`@spinajs/intl-http`](intl-http/README.md) | Reads the language of a request from the query string, a cookie or an `x-` header | Integration |
| [`@spinajs/audit-http`](audit-http/README.md) | The `Audit` route middleware: one audit trail event per request | Integration |
| [`@spinajs/http-bot`](http-bot/README.md) | Google reCAPTCHA v2 and v3 verifiers for the `@BotCheck` route guard | Integration |
| [`@spinajs/http-lazy-file-uploader`](http-lazy-file-uploader/README.md) | Answers an upload at once and copies the file to its storage later, in a queue job | Integration |
| [`@spinajs/http-socket-example`](http-socket-example/README.md) | In the repository, not published: a runnable notes server and client, with a bundle recipe | Example |

## Data and storage

Models, SQL drivers, migrations, file systems, and configuration kept outside config files.

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/orm`](orm/README.md) | Models, relations, query builder, unit of work, transactions and migrations | Core |
| [`@spinajs/orm-sqlite`](orm-sqlite/README.md) | SQLite driver: opens a database file through the `sqlite3` package | Driver |
| [`@spinajs/orm-postgres`](orm-postgres/README.md) | PostgreSQL driver on a `pg` connection pool | Driver |
| [`@spinajs/orm-mysql`](orm-mysql/README.md) | MySQL and MariaDB driver on `mysql2`, also through an SSH tunnel | Driver |
| [`@spinajs/orm-mssql`](orm-mssql/README.md) | Microsoft SQL Server driver on the `mssql` package | Driver |
| [`@spinajs/orm-pglite`](orm-pglite/README.md) | PostgreSQL inside the Node process, for tests and local development | Driver |
| [`@spinajs/orm-cli`](orm-cli/README.md) | Migration commands: apply, seed, roll back, report, and generate from the models | Tooling |
| [`@spinajs/fs`](fs/README.md) | One API for files on local disk, temp folders and remote storage | Core |
| [`@spinajs/fs-s3`](fs-s3/README.md) | Amazon S3 provider for `@spinajs/fs` | Driver |
| [`@spinajs/fs-ftp`](fs-ftp/README.md) | FTP and FTPS provider for `@spinajs/fs` | Driver |
| [`@spinajs/fs-onedrive`](fs-onedrive/README.md) | OneDrive and SharePoint provider for `@spinajs/fs`, over Microsoft Graph | Driver |
| [`@spinajs/orm-http`](orm-http/README.md) | Route arguments that load models, validated filters, DTO fields that resolve to rows | Integration |
| [`@spinajs/tenancy-orm`](tenancy-orm/README.md) | Limits `@Tenant()` models to the rows of the current tenant; keeps the tenants table | Integration |
| [`@spinajs/intl-orm`](intl-orm/README.md) | Per-language values of model columns, loaded per entity or per query | Integration |
| [`@spinajs/custom-fields`](custom-fields/README.md) | Fields of a model that an app defines at run time, kept in its metadata table | Core |
| [`@spinajs/custom-fields-http`](custom-fields-http/README.md) | Custom fields over HTTP: filter, sort and search columns of a list, and routes for the definitions | Integration |
| [`@spinajs/orm-threading`](orm-threading/README.md) | Mutex in a database table, for processes that share the database | Integration |
| [`@spinajs/dynamodb`](dynamodb/README.md) | Creates DynamoDB tables with item expiry for stores, and an in-memory client for tests | Core |
| [`@spinajs/orm-sql`](orm-sql/README.md) | The SQL layer the drivers build on; installed with a driver | Core |
| [`@spinajs/configuration-db-source`](configuration-db-source/README.md) | Reads settings from a database table, so an admin can change them at run time | Driver |
| [`@spinajs/configuration-http`](configuration-http/README.md) | HTTP API to list, read and update the settings kept in the database | Integration |
| [`@spinajs/configuration-fs-protocol`](configuration-fs-protocol/README.md) | `fs-path://` config values: the absolute path of a file of an `@spinajs/fs` provider | Driver |
| [`@spinajs/configuration-aws-secretmanager-protocol`](configuration-aws-secretmanager-protocol/README.md) | Config values from AWS Secrets Manager and Systems Manager Parameter Store | Driver |

## Authentication and authorization

Who is calling, what they may do, and the accounts and teams behind both.

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/authn`](authn/README.md) | Authentication core: login flow, strategies, MFA policy, throttle | Core |
| [`@spinajs/authn-local`](authn-local/README.md) | Login and password: argon2id hashes, password policy, change, reset and invite | Driver |
| [`@spinajs/authn-session`](authn-session/README.md) | Server-side sessions: issue, restore, rotate and revoke | Core |
| [`@spinajs/authn-http`](authn-http/README.md) | Finds the caller of every request, guards routes, and serves the login routes | Integration |
| [`@spinajs/authz`](authz/README.md) | Authorization core: may this principal do this action on this resource | Core |
| [`@spinajs/authz-rbac`](authz-rbac/README.md) | Roles with grants, assigned to a subject at a scope | Core |
| [`@spinajs/authz-http`](authz-http/README.md) | `@Access` on controllers and routes, and field filters for bodies and responses | Integration |
| [`@spinajs/authz-orm`](authz-orm/README.md) | Checks single ORM rows and filters queries by what the caller may access | Integration |
| [`@spinajs/users`](users/README.md) | User accounts: tables, create, activate, ban and delete, mails and events | Core |
| [`@spinajs/users-http`](users-http/README.md) | HTTP API of user accounts, for the signed-in user and for admins | Integration |
| [`@spinajs/authn-orm`](authn-orm/README.md) | SQL storage for the login throttle, single-use secrets, identity links and MFA | Driver |
| [`@spinajs/session-provider-db`](session-provider-db/README.md) | Session store in a table of your database, through the ORM | Driver |
| [`@spinajs/session-provider-redis`](session-provider-redis/README.md) | Session store in Redis | Driver |
| [`@spinajs/session-provider-dynamodb`](session-provider-dynamodb/README.md) | Session store in DynamoDB, one item per session | Driver |
| [`@spinajs/teams`](teams/README.md) | Teams, groups and invitations, with membership kept as role assignments | Core |
| [`@spinajs/teams-http`](teams-http/README.md) | HTTP API of teams, groups, members and invitations | Integration |
| [`@spinajs/authn-token`](authn-token/README.md) | API tokens and JWT bearer authentication | Driver |
| [`@spinajs/authn-oidc`](authn-oidc/README.md) | Sign-in with Google, Microsoft Entra ID, Keycloak, GitHub and other providers | Driver |
| [`@spinajs/authn-totp`](authn-totp/README.md) | One-time codes from an authenticator app as the second factor, with recovery codes | Driver |
| [`@spinajs/authn-webauthn`](authn-webauthn/README.md) | Passkey login, and WebAuthn as a second factor | Driver |
| [`@spinajs/authn-keys`](authn-keys/README.md) | Public-key authentication for users, services and agents, with signed requests | Driver |
| [`@spinajs/principal`](principal/README.md) | The `Principal` type and the keys that authentication, authorization and audit share | Contracts |
| [`@spinajs/authz-abac`](authz-abac/README.md) | Permit and deny policies with conditions on principal, resource and environment | Core |
| [`@spinajs/authz-rebac`](authz-rebac/README.md) | Access that follows relations such as folder and viewer, in the style of Zanzibar | Core |
| [`@spinajs/authz-http-admin`](authz-http-admin/README.md) | HTTP routes to manage roles, share links, rules, policies and scope attributes | Integration |
| [`@spinajs/authz-fs`](authz-fs/README.md) | Checks file actions on the `@spinajs/fs` providers you configure; keeps rights per file | Integration |
| [`@spinajs/authz-queue`](authz-queue/README.md) | Records who emitted a message and decides which principal its handler runs as | Integration |
| [`@spinajs/authz-cache`](authz-cache/README.md) | Sends role, grant and policy changes to other processes over the message bus | Integration |
| [`@spinajs/authn-testing`](authn-testing/README.md) | Fakes and conformance suites for your own strategies and stores | Tooling |
| [`@spinajs/authz-testing`](authz-testing/README.md) | Principal builders, fake models and conformance suites for authorization tests | Tooling |
| [`@spinajs/eslint-plugin-authz`](eslint-plugin-authz/README.md) | ESLint rules that report a query, route or job without an access decision | Tooling |
| [`@spinajs/authz-verify`](authz-verify/README.md) | Checks assertions such as "the public never updates anything" against your policy | Tooling |
| [`@spinajs/authz-convert`](authz-convert/README.md) | Converts the `rbac.*` configuration of a 2.x app to the 3.0 config files | Tooling |
| [`@spinajs/authz-ir`](authz-ir/README.md) | The policy IR: one JSON form of an app's whole authorization policy | Core |
| [`@spinajs/authz-replay`](authz-replay/README.md) | Evaluates a logged authorization decision again, as of the time it was made | Integration |

## Audit trail

Who did what and when, how a row changed, and which personal data the app holds.

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/audit`](audit/README.md) | One event shape, named trails, write modes, masking, reading and erasure | Core |
| [`@spinajs/audit-orm`](audit-orm/README.md) | Audit trails in database tables: `Model.audit()`, retention, shipping and sealing | Integration |
| [`@spinajs/orm-history`](orm-history/README.md) | Row history of models: a timeline per row, and its state at an instant | Integration |
| [`@spinajs/audit-authn`](audit-authn/README.md) | Logins, failed passwords, MFA steps and token use as `security` events of a trail | Integration |
| [`@spinajs/audit-fs`](audit-fs/README.md) | Who read, wrote, deleted or shared which file of an `@spinajs/fs` provider | Integration |
| [`@spinajs/audit-scheduler`](audit-scheduler/README.md) | What operators do to the scheduler and how its runs end, in the audit trail | Integration |
| [`@spinajs/audit-workflow`](audit-workflow/README.md) | What happens to workflow instances and their steps, in the audit trail | Integration |
| [`@spinajs/privacy`](privacy/README.md) | Marks personal data in ORM models, for subject export, erasure and retention | Integration |
| [`@spinajs/compliance`](compliance/README.md) | Compliance evidence from the manifest and logs: access, entry points, personal data | Tooling |

## Messaging, email and templates

Queues with their transports, email, and templates for HTML, PDF, images and spreadsheets.

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/queue`](queue/README.md) | Typed events and jobs, sent and consumed through a transport you configure | Core |
| [`@spinajs/queue-amqp-transport`](queue-amqp-transport/README.md) | RabbitMQ transport over AMQP 0-9-1, with publisher confirms | Driver |
| [`@spinajs/queue-sqs-transport`](queue-sqs-transport/README.md) | Amazon SQS transport with long polling | Driver |
| [`@spinajs/queue-stomp-transport`](queue-stomp-transport/README.md) | STOMP-over-WebSocket transport for brokers such as ActiveMQ | Driver |
| [`@spinajs/queue-http-progress`](queue-http-progress/README.md) | HTTP route that reports the status and progress of a job | Integration |
| [`@spinajs/queue-templates-pdf`](queue-templates-pdf/README.md) | A job that renders a PDF in a worker process and uploads it | Integration |
| [`@spinajs/email`](email/README.md) | Sends mail through named connections, at once or through the queue | Core |
| [`@spinajs/email-smtp-transport`](email-smtp-transport/README.md) | SMTP transport for `@spinajs/email`, with a timeout and retries | Driver |
| [`@spinajs/email-verification`](email-verification/README.md) | Refuses addresses whose domain cannot receive mail, is blocked or is days old | Core |
| [`@spinajs/email-verification-orm`](email-verification-orm/README.md) | Verdicts and domain lists of `@spinajs/email-verification` in a SQL database | Driver |
| [`@spinajs/email-verification-redis`](email-verification-redis/README.md) | Verdicts and domain lists of `@spinajs/email-verification` in Redis or Valkey | Driver |
| [`@spinajs/email-verification-dynamodb`](email-verification-dynamodb/README.md) | Verdicts and domain lists of `@spinajs/email-verification` in a DynamoDB table | Driver |
| [`@spinajs/templates`](templates/README.md) | Renders a model to a string or file with the engine the file extension names | Core |
| [`@spinajs/templates-handlebars`](templates-handlebars/README.md) | Renders Handlebars files, with helpers for translation, text, math and dates | Driver |
| [`@spinajs/templates-pug`](templates-pug/README.md) | Renders Pug files, with the translation helpers inside the template | Driver |
| [`@spinajs/templates-mjml`](template-mjml/README.md) | Renders MJML files to responsive HTML for email | Driver |
| [`@spinajs/templates-pdf`](templates-pdf/README.md) | Renders templates and raw HTML to PDF files in headless Chromium | Driver |
| [`@spinajs/templates-image`](templates-image/README.md) | Renders templates and raw HTML to PNG, JPEG or WebP screenshots | Driver |
| [`@spinajs/templates-csv`](templates-csv/README.md) | Renders a list of fields and rows to CSV text | Driver |
| [`@spinajs/templates-xlsx`](templates-xlsx/README.md) | Fills Excel `.xlsx` templates with your data | Driver |
| [`@spinajs/templates-puppeteer`](templates-puppeteer/README.md) | The shared Chromium engine behind the PDF and image renderers | Driver |

## Background work

Schedules and durable workflows on the app database, safe with several replicas.

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/scheduler`](scheduler/README.md) | Recurring and manual jobs on the app database, one run per occurrence across replicas | Core |
| [`@spinajs/workflow`](workflow/README.md) | Durable workflows: journaled steps, timers, signals and sagas on the app database | Core |
| [`@spinajs/scheduler-http`](scheduler-http/README.md) | HTTP API of the scheduler: list, start, cancel, retry and pause, with live updates | Integration |
| [`@spinajs/workflow-http`](workflow-http/README.md) | HTTP API to list, inspect, start, signal, cancel and retry workflow instances | Integration |
| [`@spinajs/authz-workflow`](authz-workflow/README.md) | Lets a workflow consume a signal only when `@spinajs/authz` allows its sender | Integration |
| [`@spinajs/durable`](durable/README.md) | Leases, heartbeats, retry backoff and step replay under the scheduler and workflows | Core |

## Observability and platform

Logs, metrics and traces, plus SpinaJS in Electron and the usage ping.

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/log`](log/README.md) | Named loggers with filters, written to the console, NDJSON, rotating files or your target | Core |
| [`@spinajs/telemetry`](telemetry/README.md) | Prometheus metrics, request statistics, and liveness and readiness probes | Core |
| [`@spinajs/tracing`](tracing/README.md) | OpenTelemetry bootstrap: context, W3C propagation and the spans of the framework | Core |
| [`@spinajs/log-otlp`](log-otlp/README.md) | Log target that exports entries to any OTLP/HTTP receiver | Driver |
| [`@spinajs/log-source-graphana-loki`](log-source-graphana-loki/README.md) | Log target that pushes entries to Grafana Loki | Driver |
| [`@spinajs/telemetry-otel`](telemetry-otel/README.md) | Exports OpenTelemetry traces over OTLP/HTTP | Driver |
| [`@spinajs/log-common`](log-common/README.md) | Browser-safe logging contracts: `Log`, `LogTarget`, levels, entries and filters | Contracts |
| [`@spinajs/telemetry-common`](telemetry-common/README.md) | The metric layer a library writes to: the `Metrics` singleton and `defineMetrics()` | Contracts |
| [`@spinajs/tenancy-tracing`](tenancy-tracing/README.md) | The tenant of the current scope on every span | Integration |
| [`@spinajs/electron`](electron/README.md) | Runs services in the Electron main process and calls them from the renderer | Core |
| [`@spinajs/usage`](usage/README.md) | Usage ping, on by default: hashed git remote, machine id, `@spinajs` versions, Node, platform, environment; can be turned off | Core |
