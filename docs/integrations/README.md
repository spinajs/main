# Integrations

SpinaJS works with the tools a team already runs. Some have a package of their own; the rest plug in through the container.

| How | Means |
| --- | --- |
| Package | A `@spinajs` package, tested with the framework. Install it and configure it. |
| Recipe | A guide: the library's own client wired into the container as a service. |

## Databases and ORMs

| Tool | How | What it does | Where |
| --- | --- | --- | --- |
| PostgreSQL, MySQL, SQLite, SQL Server | Package | Drivers of the SpinaJS ORM | [`orm-postgres`](../orm-postgres/README.md), [`orm-mysql`](../orm-mysql/README.md), [`orm-sqlite`](../orm-sqlite/README.md), [`orm-mssql`](../orm-mssql/README.md) |
| PGlite | Package | PostgreSQL in the process, for tests | [`orm-pglite`](../orm-pglite/README.md) |
| Prisma | Recipe | Prisma Client as a service | [Prisma](prisma.md) |
| TypeORM | Recipe | A `DataSource` as a service | [TypeORM](typeorm.md) |
| Drizzle | Recipe | Drizzle over a `pg` pool | [Drizzle](drizzle.md) |
| Redis | Package | Session and verification-code stores | [`session-provider-redis`](../session-provider-redis/README.md), [`email-verification-redis`](../email-verification-redis/README.md) |

## Sign-in providers

| Tool | How | What it does | Where |
| --- | --- | --- | --- |
| Auth0, Okta, Keycloak, Entra ID, Google, GitHub | Package | OpenID Connect sign-in (GitHub: OAuth2), with presets per provider | [`authn-oidc`](../authn-oidc/README.md), [presets](../authn-oidc/03-presets.md) |
| Passkeys | Package | WebAuthn registration and sign-in | [`authn-webauthn`](../authn-webauthn/README.md) |
| Authenticator apps | Package | TOTP codes as a second factor | [`authn-totp`](../authn-totp/README.md) |
| Clerk | Recipe | Clerk session tokens accepted by an authentication strategy | [Clerk](clerk.md) |

## Payments and billing

| Tool | How | What it does | Where |
| --- | --- | --- | --- |
| Stripe | Recipe | Checkout, and signed webhooks handled once per event | [Stripe](stripe.md) |
| Paddle, Lemon Squeezy | Recipe | Signed webhooks handled once per event | [Paddle and Lemon Squeezy](paddle-and-lemon-squeezy.md) |

## Email

| Tool | How | What it does | Where |
| --- | --- | --- | --- |
| SMTP | Package | The SMTP transport of `@spinajs/email`, with the template engines | [`email-smtp-transport`](../email-smtp-transport/README.md), [`email`](../email/README.md) |
| Resend, Postmark, SendGrid | Recipe | An `EmailSender` per provider, behind the same `EmailService` | [Email providers](email-providers.md) |

## Queues and jobs

| Tool | How | What it does | Where |
| --- | --- | --- | --- |
| RabbitMQ | Package | AMQP transport of `@spinajs/queue` | [`queue-amqp-transport`](../queue-amqp-transport/README.md) |
| Amazon SQS | Package | SQS transport | [`queue-sqs-transport`](../queue-sqs-transport/README.md) |
| ActiveMQ, Artemis | Package | STOMP transport | [`queue-stomp-transport`](../queue-stomp-transport/README.md) |
| BullMQ | Recipe | A BullMQ worker whose job handlers come from the container | [BullMQ](bullmq.md) |

## Storage and cloud

| Tool | How | What it does | Where |
| --- | --- | --- | --- |
| Amazon S3 and S3-compatible stores | Package | A file system provider of `@spinajs/fs` | [`fs-s3`](../fs-s3/README.md) |
| OneDrive | Package | A file system provider | [`fs-onedrive`](../fs-onedrive/README.md) |
| FTP | Package | A file system provider | [`fs-ftp`](../fs-ftp/README.md) |
| AWS Secrets Manager, Parameter Store | Package | Config values read from secrets and parameters | [`configuration-aws-secretmanager-protocol`](../configuration-aws-secretmanager-protocol/README.md) |
| DynamoDB | Package | Session and verification-code stores | [`session-provider-dynamodb`](../session-provider-dynamodb/README.md), [`email-verification-dynamodb`](../email-verification-dynamodb/README.md) |

## Observability

| Tool | How | What it does | Where |
| --- | --- | --- | --- |
| OpenTelemetry | Package | Trace export over OTLP; a log target for any OTLP receiver | [`telemetry-otel`](../telemetry-otel/README.md), [`log-otlp`](../log-otlp/README.md) |
| Grafana Loki | Package | A log target that pushes entries to Loki | [`log-source-graphana-loki`](../log-source-graphana-loki/README.md) |
| Sentry | Recipe | 5xx replies and error log entries reported to Sentry | [Sentry](sentry.md) |
| PostHog | Recipe | Product events captured from controllers and jobs | [PostHog](posthog.md) |

## Frontends

| Tool | How | What it does | Where |
| --- | --- | --- | --- |
| Any frontend, eg. React, Next.js, Vue | Package | A typed HTTP client generated from the manifest | [`client`](../client/README.md) |
| Swagger UI | Package | The OpenAPI document and Swagger UI at run time | [`http-swagger`](../http-swagger/README.md) |

## What you keep

Whichever library answers the query or sends the mail, the rest of the request path is SpinaJS: arguments validated from their types, errors as `application/problem+json`, policies and `@Access` on the routes, the HTTP audit of requests and the typed client generated from the manifest.

## Missing an integration?

[Open an issue](https://github.com/spinajs/main/issues/new) with the name of the library and what you want to do with it.
