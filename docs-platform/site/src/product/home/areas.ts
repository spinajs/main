interface AreaCard {
  /** The anchor of the area on `/packages/`. */
  id: string;
  name: string;
  tagline: string;
  text: string;
  /** Some packages of the area. test/product-areas.test.ts compares them with docs/README.md. */
  packages: readonly string[];
}

export const AREA_CARDS: readonly AreaCard[] = [
  {
    id: 'core',
    name: 'Core',
    tagline: 'The container everything runs in.',
    text: 'Dependency injection, configuration with typed paths, validation, exceptions and translations.',
    packages: ['di', 'configuration', 'validation', 'exceptions', 'reflection', 'hooks', 'intl', 'util'],
  },
  {
    id: 'build-manifest-and-tooling',
    name: 'Build and tooling',
    tagline: 'Your app, known before it runs.',
    text: 'The compiler writes the manifest; the CLI builds, checks and generates. Typed client, OpenAPI and AsyncAPI follow.',
    packages: ['cli', 'compiler', 'manifest', 'client', 'openapi', 'asyncapi', 'testing'],
  },
  {
    id: 'http-and-sockets',
    name: 'HTTP and sockets',
    tagline: 'Controllers, routes and live connections.',
    text: 'Decorated controllers, route arguments, one middleware contract, WebSockets with typed contracts and uploads.',
    packages: ['http', 'http-socket', 'http-swagger', 'upload', 'cache-http', 'intl-http'],
  },
  {
    id: 'data-and-storage',
    name: 'Data and storage',
    tagline: 'Models, migrations and files.',
    text: 'An ORM with SQLite, MySQL, PostgreSQL and MSSQL drivers, migrations, and a file system over local disk, S3 and FTP.',
    packages: ['orm', 'orm-sqlite', 'orm-mysql', 'orm-postgres', 'orm-mssql', 'orm-cli', 'fs', 'fs-s3'],
  },
  {
    id: 'authentication-and-authorization',
    name: 'Security',
    tagline: 'Who is calling, and what they may do.',
    text: 'Sessions, tokens, OIDC, TOTP and WebAuthn. Authorization with RBAC, ABAC and relationship-based rules.',
    packages: ['authn', 'authn-oidc', 'authn-webauthn', 'authz', 'authz-rbac', 'authz-rebac', 'users', 'teams'],
  },
  {
    id: 'audit-trail',
    name: 'Audit trail',
    tagline: 'What happened, and who did it.',
    text: 'One event shape, named trails, masking and erasure. Row history of ORM models and sealed, verifiable trails.',
    packages: ['audit', 'audit-orm', 'orm-history', 'audit-authn'],
  },
  {
    id: 'messaging-email-and-templates',
    name: 'Messaging and templates',
    tagline: 'Queues, email and documents.',
    text: 'A queue over AMQP, SQS and STOMP, email over SMTP, and templates that render HTML, PDF, CSV and XLSX.',
    packages: ['queue', 'queue-amqp-transport', 'queue-sqs-transport', 'email', 'templates', 'templates-pdf'],
  },
  {
    id: 'background-work',
    name: 'Jobs and workflows',
    tagline: 'Work that outlives the request.',
    text: 'Scheduled jobs, durable execution and workflows that continue after a restart.',
    packages: ['scheduler', 'workflow', 'durable', 'scheduler-http', 'workflow-http'],
  },
  {
    id: 'observability-and-platform',
    name: 'Observability',
    tagline: 'Logs, metrics and traces.',
    text: 'Structured logs with OTLP and Loki targets, metrics, and OpenTelemetry tracing.',
    packages: ['log', 'log-otlp', 'telemetry', 'telemetry-otel', 'tracing'],
  },
];
