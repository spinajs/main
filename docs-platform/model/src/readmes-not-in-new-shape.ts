/**
 * Package READMEs that still break a rule of `package-readme.ts`. Remove the name first; `check:docs` then prints what is
 * left. Never add one. Packages of one group are reshaped together, so parallel branches do not touch neighbouring lines.
 */
export const READMES_NOT_IN_NEW_SHAPE: readonly string[] = [


  'http',

  'orm',
  'orm-sql',

  'fs',
  'cli',


  'orm-postgres',
  'orm-mysql',
  'orm-mssql',
  'orm-sqlite',




  'client',
  'http-socket-common',




  'compiler-api',
  'eslint-plugin-authz',
  'eslint-plugin-orm',
  'codemods',
  'create-spinajs',
  'testing',
  'reflection',
  'hooks',
  'threading',

  'audit',
  'audit-fs',
  'audit-scheduler',
  'audit-workflow',
  'authn',
  'authn-cache',
  'authn-http',
  'authn-keys',
  'authn-local',
  'authn-oidc',
  'authn-orm',
  'authn-session',
  'authn-testing',
  'authn-token',
  'authn-totp',
  'authn-webauthn',
  'authz',
  'authz-abac',
  'authz-cache',
  'authz-convert',
  'authz-fs',
  'authz-http',
  'authz-http-admin',
  'authz-ir',
  'authz-orm',
  'authz-queue',
  'authz-rbac',
  'authz-rebac',
  'authz-testing',
  'cache-http',
  'compliance',
  'configuration-db-source',
  'configuration-http',
  'electron',
  'email-verification',
  'email-verification-dynamodb',
  'email-verification-orm',
  'email-verification-redis',
  'http-lazy-file-uploader',
  'http-socket',
  'http-socket-client',
  'http-socket-example',
  'http-swagger',
  'intl-http',
  'intl-orm',
  'orm-history',
  'orm-http',
  'orm-threading',
  'queue-amqp-transport',
  'queue-http-progress',
  'queue-sqs-transport',
  'queue-stomp-transport',
  'replay',
  'session-provider-db',
  'session-provider-dynamodb',
  'session-provider-redis',
  'teams',
  'telemetry',
  'telemetry-otel',
  'tenancy',
  'tenancy-cache',
  'tenancy-http',
  'tenancy-orm',
  'tenancy-tracing',
  'upload',
  'users',
  'users-http',
];
