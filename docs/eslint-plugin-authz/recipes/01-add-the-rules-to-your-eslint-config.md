# Add the authz rules to your ESLint config

Wire `@spinajs/eslint-plugin-authz` into `eslint.config.mjs` so an unscoped list query, an unguarded route, socket handler or queue job fails lint in the editor and in CI, before the code ever runs.

## When to use

- Your app uses `@spinajs/authz-orm`, `@spinajs/authz-http`, `@spinajs/http-socket` or `@spinajs/authz-queue`, and you want a missing check reported before review.
- The run-time guard of `@spinajs/authz-orm` is off in production, and you want the same check in CI.
- You move an app from `.eslintrc` to a flat config.

## What you need

- Packages: `@spinajs/eslint-plugin-authz`, `eslint` 9 or 10, `typescript-eslint` 8, `typescript` `>=4.8.4 <6.1.0`
- A `tsconfig.json` whose program contains the files that declare your models: `require-accessible` finds `@AccessResource` models through the type checker.

## Steps

1. Install the plugin next to ESLint and typescript-eslint.

```sh
npm install --save-dev @spinajs/eslint-plugin-authz eslint typescript-eslint typescript
```

2. Create `eslint.config.mjs`. Give the TypeScript files the typescript-eslint parser with type information, then add `configs.recommended` with the same `files`.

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
  // recommended sets no `files`; unscoped it also lints this .mjs file, where require-accessible has no types and throws
  { ...authz.configs.recommended, files: ['src/**/*.ts'] },
);
```

3. Turn on `no-raw-request` for your controllers. It is not in `configs.recommended`. Rule options go in a plain `rules` entry: the plugin is already registered under `@spinajs/authz`.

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
    files: ['src/controllers/**/*.ts'],
    rules: { '@spinajs/authz/no-raw-request': 'error' },
  },
);
```

4. Add a lint script and run it in CI. `require-handler-access` is a warning in `configs.recommended`; `--max-warnings 0` fails the build on it too.

```json
{
  "scripts": {
    "lint": "eslint src --max-warnings 0"
  }
}
```

```sh
npm run lint
```

## How it works

`configs.recommended` (`name: '@spinajs/authz/recommended'`) registers the plugin under the prefix `@spinajs/authz` and turns on four rules:

| Rule | Level | Needs types | Reports | Run-time twin |
| --- | --- | --- | --- | --- |
| `require-accessible` | `error` | yes | A multi-row read of an `@AccessResource` model with no `.accessible()`, `.unscoped(reason)` or enclosing `runAs(SYSTEM, ...)` | The [`authz-orm` runtime guard](../../authz-orm/07-runtime-guard.md), which throws only in the `test` env |
| `require-access` | `error` | no | An http route with no `@Access`, `@Policy`, `@AllowAnonymous` or `@Public` on it or its class | The [unguarded routes report](../../authz-http/10-access-metadata-and-openapi.md#unguarded-routes) at boot |
| `require-socket-access` | `error` | no | A socket `@Command` or `@OnEvent` with no `@SocketAccess`, `@SocketPolicy` or `@SocketPolicyGroup` on it or its class | The socket server's default deny (`no_policy`), see [Policies and `@SocketAccess`](../../http-socket/10-policies-and-access.md) |
| `require-handler-access` | `warn` | no | A queue job with neither `@Job({ access })` nor `@SystemTask(reason)` | [Job authorization](../../authz-queue/01-job-authorization.md) in `@spinajs/authz-queue` |

`no-raw-request` (`@Req()`, `@Res()` and `bodyField()` in controllers) is the fifth rule, off until you turn it on.

Each rule reads one file. `spinajs doctor` of `@spinajs/compiler` checks the same entry points across classes, inheritance and packages (AUTHZ003, AUTHZ004); see [spinajs doctor](../../compiler/doctor.md). The rules are the fast editor path to its findings. Exports and the full config reference: [Flat config setup](../01-flat-config-setup.md).

## Variations

- **Raise job checks to errors now.** Add `rules: { '@spinajs/authz/require-handler-access': 'error' }` in an entry after the recommended one, instead of `--max-warnings 0`.
- **Several tsconfig projects.** `projectService: true` finds the nearest `tsconfig.json` per file. Use `parserOptions.project` with a list of files when your layout needs it.
- **Coming from `.eslintrc`.** `plugin:@spinajs/authz/recommended` does not resolve. Move to `eslint.config.mjs`; a full config is in [Flat config setup](../01-flat-config-setup.md#examples).

## Pitfalls

- **`configs.recommended` without `files` breaks on JavaScript files.** ESLint lints `*.js` and `*.mjs` too, `eslint.config.mjs` included, and `require-accessible` throws typescript-eslint's "requires type information" error there. Spread it with `files`, as in step 2.
- **Registering the plugin twice throws.** `{ plugins: { '@spinajs/authz': authz } }` in an entry that matches the same files as `configs.recommended` fails with `Cannot redefine plugin "@spinajs/authz"`: the two objects differ. Set rule options with `rules` alone, as in step 3.
- **Models outside the TypeScript program are not found.** A model file that no `tsconfig.json` includes has no type, so its queries are not checked.
- **Compiled models lose their decorators.** A model imported from a built package (a `.d.ts`) shows no `@AccessResource`; list its class name in `resources` ([Tune a rule or suppress one finding](03-tune-or-suppress-a-rule.md)).

## See also

- [Fix what the authz rules report](02-fix-what-the-rules-report.md)
- [Flat config setup](../01-flat-config-setup.md)
- [The `require-accessible` rule](../02-require-accessible.md)
- [Access lists](../../authz-orm/01-access-lists.md) in authz-orm
