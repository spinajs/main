# Flat config setup

The plugin ships as an ESLint flat-config plugin. Spread `configs.recommended` into `eslint.config.mjs`, with the `files` of your TypeScript sources, to turn on `require-accessible`, `require-access` and `require-socket-access` as errors and `require-handler-access` as a warning, or register the plugin yourself to set a rule's options.

## How it works

1. ESLint loads `eslint.config.mjs`, which imports the default export of `@spinajs/eslint-plugin-authz`.
2. The default export is the plugin object: `meta.name` (`@spinajs/eslint-plugin-authz`), `rules` and `configs`.
3. `configs.recommended` registers the plugin under the prefix `@spinajs/authz` and sets `require-accessible`, `require-access` and `require-socket-access` to `error` and `require-handler-access` to `warn`.
4. For every linted file, `require-accessible` asks typescript-eslint's parser services for the type checker. On a file linted without type information, typescript-eslint throws its missing-type-information error.

## Exports

| Export | Type | Meaning |
| --- | --- | --- |
| default export | flat-config plugin | `{ meta, rules, configs }`; put it in `plugins` or spread `configs.recommended` |
| `configs.recommended` | `FlatConfig.Config` | `name: '@spinajs/authz/recommended'`, the plugin under `@spinajs/authz`, `require-accessible`, `require-access`, `require-socket-access` as `error`, `require-handler-access` as `warn`; no `files` |
| `rules` | object | `{ 'require-accessible', 'require-access', 'no-raw-request', 'require-socket-access', 'require-handler-access' }`; `no-raw-request` is not in `configs.recommended` |
| `requireAccessible`, `requireAccess`, `noRawRequest`, `requireSocketAccess`, `requireHandlerAccess` | rule modules | The rules themselves, for a custom plugin object or `RuleTester` |
| `ROUTE_DECORATORS`, `GUARD_DECORATORS` | `ReadonlySet<string>` | The decorator names `require-access` treats as routes and as guards ([the rule page](04-require-access.md)) |
| `RAW_REQUEST_DECORATORS`, `RAW_BODY_READERS` | `ReadonlySet<string>` | The decorator and function names `no-raw-request` refuses ([the rule page](05-no-raw-request.md)) |
| `SOCKET_HANDLER_DECORATORS`, `SOCKET_GUARD_DECORATORS` | `ReadonlySet<string>` | The decorator names `require-socket-access` treats as socket handlers and as guards ([the rule page](06-require-socket-access.md)) |
| `isAccessResourceClass`, `primaryKeyOf` | functions | The type-checker helpers `require-accessible` uses to find `@AccessResource` classes and their `@Primary()` property ([Detection helpers](03-detection-helpers.md)) |
| `QUERY_ROOTS`, `PRIMARY_KEY_READS`, `KEY_LIST_READS`, `READ_SHORTCUTS`, `EXECUTING_MEMBERS`, `SCOPING_MEMBERS` | `ReadonlySet<string>` | The ORM member names `require-accessible` reads ([Detection helpers](03-detection-helpers.md#exports)) |
| `RequireAccessibleOptions`, `RequireAccessOptions`, `NoRawRequestOptions`, `RequireSocketAccessOptions` | interfaces | The options of each rule |
| `RequireAccessibleMessageIds`, `RequireAccessMessageIds`, `NoRawRequestMessageIds`, `RequireSocketAccessMessageIds`, `RequireHandlerAccessMessageIds` | types | The message ids of each rule |

## Configuration

`configs.recommended` sets no `files`, so on its own it applies to every file ESLint lints, `eslint.config.mjs` included. Spread it with the `files` of your TypeScript sources, `{ ...authz.configs.recommended, files: ['src/**/*.ts'] }`, or put it in `extends` of an entry that has them, as the root `eslint.config.mjs` of this repository does.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `rules['@spinajs/authz/require-accessible']` | rule level, or `[level, options]` | `'error'` in `configs.recommended` | `'off'`, `'warn'`, `'error'`; options per [the rule page](02-require-accessible.md#configuration) | Turns the rule on and passes `resources` |
| `rules['@spinajs/authz/require-access']` | rule level, or `[level, options]` | `'error'` in `configs.recommended` | `'off'`, `'warn'`, `'error'`; options per [the rule page](04-require-access.md#configuration) | Turns the rule on and passes `routeDecorators` and `guardDecorators` |
| `rules['@spinajs/authz/require-socket-access']` | rule level, or `[level, options]` | `'error'` in `configs.recommended` | `'off'`, `'warn'`, `'error'`; options per [the rule page](06-require-socket-access.md#configuration) | Turns the rule on and passes `guardDecorators` |
| `rules['@spinajs/authz/require-handler-access']` | rule level | `'warn'` in `configs.recommended` | `'off'`, `'warn'`, `'error'`; no options | Turns the rule on ([the rule page](07-require-handler-access.md)) |
| `rules['@spinajs/authz/no-raw-request']` | rule level, or `[level, options]` | not set | `'off'`, `'warn'`, `'error'`; options per [the rule page](05-no-raw-request.md#configuration) | Turns the rule on and passes `decorators` and `functions` |
| `languageOptions.parser` | parser | none | `tseslint.parser` | Required for TypeScript files |
| `languageOptions.parserOptions.projectService` | `boolean` | none | `true` | Type information through the TypeScript project service; `project` works too |

## Important behaviour

- `require-accessible` needs type information (`meta.docs.requiresTypeChecking` is `true`); the other four rules do not. A file linted without type information (an `.mjs` config, a `.js` script) makes `require-accessible` throw typescript-eslint's "requires type information" error, so give `configs.recommended` the `files` of your TypeScript sources.
- `require-accessible` resolves each model through the type checker, so the files that declare your models must belong to the linted TypeScript project.
- The plugin prefix is `@spinajs/authz`. Use it in rule keys and in `eslint-disable` comments: `// eslint-disable-next-line @spinajs/authz/require-accessible`.
- Unknown options and duplicate names fail the config: every option schema has `additionalProperties: false`, and every list has `uniqueItems: true`.
- SpinaJS lints its own packages with `configs.recommended` in the root `eslint.config.mjs`, with `require-access` switched off there: it would flag the open endpoints of existing controllers and many test fixtures. `no-raw-request` is on there for `packages/{authn,authz}*/src`. `require-socket-access` is off for `packages/*/test/**`, whose socket suites register probe controllers without policies. That config does not lint your app: add the plugin to your app's lint step and fail the build on errors.

## Best practices

- List compiled access resources in `resources` when you set the rule yourself: `Team` and `Group` of `@spinajs/teams` lose their `@AccessResource` in `.d.ts`, and `JobModel` of `@spinajs/queue` becomes a resource only through `registerAccessResource()` in `@spinajs/authz-queue` ([details](02-require-accessible.md#configuration)).
- Keep `require-accessible` at `error`. A flagged query is an authorization hole in production, where the runtime guard is off.
- Keep the run-time guard on in tests (`APP_ENV=test`); it catches what `require-accessible` misses ([what it misses](02-require-accessible.md#what-it-misses)).

## Examples

### Lint an app with the recommended config

```js
// eslint.config.mjs
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import authz from '@spinajs/eslint-plugin-authz';

export default defineConfig(
  {
    files: ['src/**/*.ts'],
    languageOptions: { parser: tseslint.parser, parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  },
  { ...authz.configs.recommended, files: ['src/**/*.ts'] },
);
```

### Flag queries of `Team`, `Group` and `JobModel` from compiled packages

```js
// eslint.config.mjs
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import authz from '@spinajs/eslint-plugin-authz';

export default defineConfig(
  {
    files: ['src/**/*.ts'],
    languageOptions: { parser: tseslint.parser, parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  },
  { ...authz.configs.recommended, files: ['src/**/*.ts'] },
  {
    files: ['src/**/*.ts'],
    rules: { '@spinajs/authz/require-accessible': ['error', { resources: ['Team', 'Group', 'JobModel'] }] },
  },
);
```

`Team` and `Group` carry `@AccessResource` in the source of `@spinajs/teams`, which its `.d.ts` drops. `JobModel` of `@spinajs/queue` has no decorator at all: `@spinajs/authz-queue` makes it the `job` resource with `registerAccessResource()` at run time. Set options in a plain `rules` entry: adding `plugins: { '@spinajs/authz': authz }` next to `configs.recommended` throws `Cannot redefine plugin`. `User` of `@spinajs/users` is not an access resource; an app that makes it one declares a subclass with `@AccessResource` in its own source, which the rule finds without the option.

## Related

- [The `require-accessible` rule](02-require-accessible.md), [`require-access`](04-require-access.md), [`no-raw-request`](05-no-raw-request.md), [`require-socket-access`](06-require-socket-access.md) and [`require-handler-access`](07-require-handler-access.md): what each rule reports and its options.
- [The runtime guard](../authz-orm/07-runtime-guard.md): the `@spinajs/authz-orm` check `require-accessible` mirrors.
