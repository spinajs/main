// Existing violations live in eslint-suppressions.json, so only new errors fail `npm run lint`.
// After fixing old ones run `npm run lint:prune`; never regenerate the file to hide new ones.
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
  'packages/authn/src/{contracts/session-state.ts,service/boot/check-config.ts,throttle/memory-throttle.ts}',
  'packages/authn-oidc/src/token/logout-token.ts',
  'packages/authz/src/{admin/forget.ts,admin/list-guard.ts,cli/base.ts,conditions/parse.ts,describe.ts,host/contributor.ts,host/push.ts}',
  'packages/authz-abac/src/model/policies.ts',
  'packages/authz-orm/src/{adapter.ts,cli/commands/compile.ts}',
  'packages/authz-rbac/src/{admin/memory/link-store.ts,admin/rules.ts}',
  'packages/authz-rebac/src/model/caveats.ts',
  'packages/authz-testing/src/{behaviour/expect.ts,conformance/common.ts,conformance/model.ts}',
  'packages/configuration/src/util.ts',
  'packages/configuration-aws-secretmanager-protocol/src/utils.ts',
  'packages/configuration-db-source/src/bootstrap.ts',
  'packages/di/src/describe.ts',
  'packages/electron/src/{ipc-bridge.ts,ipc.ts}',
  'packages/email/src/events/EmailSendFailed.ts',
  'packages/email-verification/src/verifiers/dns.ts',
  'packages/fs/src/actions.ts',
  'packages/http/src/{error.ts,problem.ts}',
  'packages/http-socket/src/registry.ts',
  'packages/orm/src/{converters.ts,migrator.ts,schema-diff/render-sql.ts}',
  'packages/orm-conformance/src/runner.ts',
  'packages/orm-history/src/coverage.ts',
  'packages/orm-postgres/src/statements.ts',
  'packages/orm-sql/src/literals.ts',
  'packages/privacy/src/{cli/output.ts,erase.ts,per-tenant.ts,retention.ts}',
  'packages/reflection/src/index.ts',
  'packages/scheduler/src/{cli-support/SchedulerCommand.ts,cli-support/follow.ts}',
  'packages/simulation/src/harness.ts',
  'packages/tenancy-orm/src/{lifecycle/announce.ts,lifecycle/known-bridges.ts}',
  'packages/testing-orm/src/tenancy/run.ts',
];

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
    // Packages without @spinajs/di among their dependencies.
    ignores: ['packages/{asyncapi,authn-testing,authz-ir,authz-verify,client,codemods,compiler,compiler-api,create-spinajs,eslint-plugin-authz,eslint-plugin-orm,exceptions,http-socket-client,http-socket-common,manifest,openapi,principal,usage,util}/**'],
    plugins: { repo: { rules: { 'no-helper-copies': noHelperCopies } } },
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
