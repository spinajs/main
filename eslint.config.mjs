// Existing violations live in eslint-suppressions.json, so only new errors fail `npm run lint`.
// After fixing old ones run `npm run lint:prune`; never regenerate the file to hide new ones.
import { globSync, readFileSync, readdirSync } from 'node:fs';
import { defineConfig } from 'eslint/config';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import promise from 'eslint-plugin-promise';
import security from 'eslint-plugin-security';
import tsdoc from 'eslint-plugin-tsdoc';
import authz from '@spinajs/eslint-plugin-authz';
import orm from '@spinajs/eslint-plugin-orm';
import { noHelperCopies } from './scripts/no-helper-copies.mjs';

// Files that had a copy before the rule existed: a warning there, an error everywhere else. Take files out, never add one.
const OLD_HELPER_COPIES = [
  'packages/audit-http/src/capture.ts',
  'packages/audit-orm/src/{retention.ts,seal/seal.ts,ship/backlog.ts,table-reader.ts}',
  'packages/authn-oidc/src/token/logout-token.ts',
  'packages/authz/src/{admin/forget.ts,admin/list-guard.ts,cli/base.ts,conditions/parse.ts}',
  'packages/authz-orm/src/cli/commands/compile.ts',
  'packages/authz-rbac/src/admin/rules.ts',
  'packages/authz-rebac/src/model/caveats.ts',
  'packages/configuration/src/util.ts',
  'packages/di/src/describe.ts',
  'packages/email/src/events/EmailSendFailed.ts',
  'packages/email-verification/src/verifiers/dns.ts',
  'packages/http-socket/src/registry.ts',
  'packages/orm/src/{migrator.ts,schema-diff/render-sql.ts}',
  'packages/orm-history/src/coverage.ts',
  'packages/privacy/src/{cli/output.ts,erase.ts,per-tenant.ts,retention.ts}',
  'packages/reflection/src/index.ts',
  'packages/scheduler/src/{cli-support/SchedulerCommand.ts,cli-support/follow.ts}',
  'packages/tenancy-orm/src/{lifecycle/announce.ts,lifecycle/known-bridges.ts}',
  'packages/testing-orm/src/tenancy/run.ts',
  'packages/util/src/{args.ts,json.ts,string.ts}',
];

// Files that printed with `console` before the rule existed. The same here: take files out, never add one.
const OLD_CONSOLE = [
  'packages/authn-http/src/{cli/AuthnCheckConfig.ts,v3/register.ts}',
  'packages/authn-totp/src/cli/Generate2FaQrCode.ts',
  'packages/authz/src/cli/base.ts',
  'packages/authz-convert/src/cli.ts',
  'packages/cli/src/cliLog.ts',
  'packages/cli/src/cli/{AuthzExport,AuthzImport,DumpConfig,GenerateAsyncApi,GenerateClient,GenerateConfigTypes,GenerateOpenApi,Upgrade}.ts',
  'packages/electron/src/electronRendererLogger.ts',
  'packages/email-verification/src/cli/{AllowDomains,BlockDomains,CheckEmail,ListDomains,SyncLists,UnlistDomains}.ts',
  'packages/manifest/src/runtime.ts',
  'packages/orm-cli/src/cli/{MigrateCreate,MigrateStatus,MigrateUp}.ts',
  'packages/scheduler/src/cli-support/SchedulerCommand.ts',
  'packages/templates/src/cli/render.ts',
  'packages/tenancy-orm/src/cli/commands/{tenant-create,tenant-delete,tenant-export,tenant-list,tenant-migrate-resolve,tenant-migrate,tenant-resume,tenant-rls,tenant-suspend}.ts',
  'packages/upload/src/cli/UploadSweep.ts',
];

// Files that read `process.env` before the rule existed. The same here: take files out, never add one.
const OLD_PROCESS_ENV = [
  'packages/authn/src/service/boot/env.ts',
  'packages/authn-local/src/defaults.ts',
  'packages/authz/src/host/env.ts',
  'packages/authz-convert/src/load.ts',
  'packages/authz-http/src/access/slot-policy.ts',
  'packages/authz-orm/src/guard/env.ts',
  'packages/email/src/index.ts',
  'packages/http/src/cache.ts',
  'packages/log/src/bootstrap.ts',
  'packages/orm-conformance/src/targets.ts',
  'packages/orm-postgres/src/index.ts',
  'packages/telemetry-otel/src/export-endpoint.ts',
];

// Test support and the example app: they ship in `src/` but are no part of an application.
const TEST_KITS = ['packages/{authn-testing,authz-testing,http-socket-example,simulation,testing,testing-orm}/src/**', 'packages/*/src/testing/**'];

// Each file of scripts/lint-rules exports a `rule` and how often a file broke it before it existed (`oldBreaks`): lint-rules.test.mjs holds the numbers.
const LINT_RULES = await Promise.all(
  readdirSync(new URL('./scripts/lint-rules/', import.meta.url)).map(async (file) => ({ name: file.replace('.mjs', ''), ...(await import(`./scripts/lint-rules/${file}`)) })),
);

const repo = { rules: { 'no-helper-copies': noHelperCopies, ...Object.fromEntries(LINT_RULES.map(({ name, rule }) => [name, rule])) } };

export default defineConfig(
  {
    ignores: [
      '**/node_modules/**',
      '**/lib/**',
      '**/*.d.ts',
      '**/test/fixtures/**',
      // An npm project of its own with its own eslint.config.mjs; its dependencies are not in the root install.
      'docs-platform/**',
      // The Next.js fixture's build output and generated client.
      'fixtures/*/.next/**',
      'fixtures/*/generated/**',
      // Their tsconfig.json does not include test/, so the typed rules have no program for it.
      'packages/{di,orm-threading,session-provider-redis,util}/test/**',
      // Files copied into new apps; they compile only inside a generated app.
      'packages/create-spinajs/templates/**',
    ],
  },
  {
    files: ['packages/*/{src,test,suites}/**/*.ts'],
    extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked, promise.configs['flat/recommended'], security.configs.recommended, authz.configs.recommended],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { tsdoc },
    rules: {
      'tsdoc/syntax': 'warn',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      // Abstract DI tokens are typed as the service, yet resolve to a promise when the registered implementation is an AsyncService.
      '@typescript-eslint/await-thenable': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' }],
      'security/detect-unsafe-regex': 'off',
      // Flags the open endpoints of existing controllers (login, metrics) and many test fixtures; opt in per package once they carry @AllowAnonymous.
      '@spinajs/authz/require-access': 'off',
    },
  },
  {
    files: ['packages/*/test/**/*.ts'],
    rules: {
      // chai assertions are property reads: expect(x).to.be.true
      '@typescript-eslint/no-unused-expressions': 'off',
      // Socket suites register probe controllers without policies and run them under http.socket.access.default 'allow'.
      '@spinajs/authz/require-socket-access': 'off',
    },
  },
  {
    // Every authn/authz route input goes through route-argument validation (input-validation plan D12).
    files: ['packages/{authn,authz}*/src/**/*.ts'],
    rules: { '@spinajs/authz/no-raw-request': 'error' },
  },
  {
    // The O6 strict packages. typed-sql checks only files with an app.manifest.json between them and their package.json, which a library has not, so this is inert until one is built (A15).
    files: ['packages/{scheduler,authz-rbac,authn-orm,upload,users,users-http,teams,authn-token,session-provider-db,authz-orm,authz-rebac,authn-webauthn,email-verification-orm,orm-http,orm-threading,audit-orm,tenancy-orm,orm-history,cache-orm,privacy}/src/**/*.ts'],
    plugins: { '@spinajs/orm': orm },
    rules: { '@spinajs/orm/typed-sql': 'error' },
  },
  {
    // The one place the rule runs against a real app manifest in this repo: the plugin's fixture app, manifest named explicitly.
    // Typed rules off, the authz one included: the plugin's tsconfig.json excludes test/fixtures, so projectService has no program for this file.
    files: ['packages/eslint-plugin-orm/test/fixtures/app/src/**/*.ts'],
    extends: [tseslint.configs.disableTypeChecked],
    plugins: { '@spinajs/orm': orm },
    rules: { '@spinajs/orm/typed-sql': ['error', { manifest: 'packages/eslint-plugin-orm/test/fixtures/app/app.manifest.json' }], '@spinajs/authz/require-accessible': 'off' },
  },
  {
    files: ['packages/*/src/**/*.ts'],
    rules: {
      complexity: ['error', { max: 15 }],
      'max-depth': ['error', 4],
      'max-nested-callbacks': ['error', 3],
    },
  },
  {
    files: ['packages/*/src/**/*.ts'],
    // What writes the log, and the packages below it, have no logger to use.
    ignores: [...TEST_KITS, 'packages/{di,exceptions,internal-logger,log,log-common,util}/src/**'],
    rules: { 'no-console': 'error' },
  },
  {
    files: OLD_CONSOLE,
    rules: { 'no-console': 'warn' },
  },
  {
    files: ['packages/*/src/**/*.ts'],
    // Config files turn variables into settings; the packages are the configuration itself, what it is built on, and the app generator.
    ignores: [...TEST_KITS, 'packages/*/src/config/**', 'packages/{configuration,configuration-common,create-spinajs,manifest,util}/src/**'],
    rules: { 'no-restricted-properties': ['error', { object: 'process', property: 'env', message: "Read it with @Config('process.env.NAME')." }] },
  },
  {
    files: OLD_PROCESS_ENV,
    rules: { 'no-restricted-properties': ['warn', { object: 'process', property: 'env' }] },
  },
  ...LINT_RULES.flatMap(lintRuleConfig),
  {
    files: dependentsOfExceptions(),
    plugins: { repo },
    rules: { 'repo/no-helper-copies': 'error' },
  },
  {
    files: OLD_HELPER_COPIES,
    rules: { 'repo/no-helper-copies': 'warn' },
  },
  {
    // One TypeScript per compile: the engine and every compiler plugin take `ts` from @spinajs/compiler-api.
    files: ['packages/compiler/src/**/*.ts', 'packages/*/src/compiler/**/*.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', { paths: [{ name: 'typescript', message: "Import { ts } from '@spinajs/compiler-api': a second copy of TypeScript numbers its syntax kinds differently.", allowTypeImports: false }] }],
    },
  },
  {
    files: ['packages/*/src/**/*.ts'],
    // the test-support packages' database helpers: what they ship is the test database a test asks for
    ignores: ['packages/testing-orm/src/database.ts', 'packages/simulation/src/env.ts'],
    rules: ormTestingBan(),
  },
  {
    files: ['packages/orm/src/**/*.ts'],
    ignores: ['packages/orm/src/testing/**'],
    rules: ormTestingBan(String.raw`^(\.\.?\/)+testing(\/|$)`),
  },
);

/**
 * Keeps `@spinajs/orm/testing` out of shipped code. A module name only known at runtime escapes it; the helper's
 * production refusal is the backstop.
 */
function ormTestingBan(...extra) {
  const message = 'Test helper: applications migrate with `npx spinajs migrate-up`.';
  // the bare subpath is a `paths` entry, so the patterns leave it out rather than report it twice
  const deep = [String.raw`^@spinajs\/orm\/testing\/`, String.raw`^@spinajs\/orm\/lib\/([\w-]+\/)?testing(\/|$)`, String.raw`(^|\/)orm\/src\/testing(\/|$)`, ...extra];
  const literal = `/${[String.raw`^@spinajs\/orm\/testing$`, ...deep].join('|')}/`;

  return {
    'no-restricted-imports': ['error', { paths: [{ name: '@spinajs/orm/testing', message }], patterns: [{ regex: deep.join('|'), message }] }],
    'no-restricted-syntax': [
      'error',
      {
        // import(), require(), createRequire(...)(), and TypeScript's import x = require()
        selector: `:matches(ImportExpression[source.value=${literal}], CallExpression[arguments.0.value=${literal}], TSExternalModuleReference[expression.value=${literal}])`,
        message,
      },
    ],
  };
}

/** An error in package source and a warning in the files of `oldBreaks`; `ignores` names packages the rule cannot hold for. */
function lintRuleConfig({ name, ignores = [], oldBreaks = {} }) {
  const oldFiles = Object.keys(oldBreaks);
  return [
    { files: ['packages/*/src/**/*.ts'], ignores: [...TEST_KITS, ...ignores], plugins: { repo }, rules: { [`repo/${name}`]: 'error' } },
    ...(oldFiles.length > 0 ? [{ files: oldFiles, rules: { [`repo/${name}`]: 'warn' } }] : []),
  ];
}

/** The other packages cannot import errorMessage() without a new dependency, and browser code must not have one. */
function dependentsOfExceptions() {
  return globSync('packages/*/package.json', { cwd: import.meta.dirname })
    .filter((file) => '@spinajs/exceptions' in (JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8')).dependencies ?? {}))
    .map((file) => file.replaceAll('\\', '/').replace('package.json', 'src/**/*.ts'));
}
