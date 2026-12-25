# `@spinajs/eslint-plugin-authz`

ESLint rules for SpinaJS authorization. They report a query, route, socket handler or queue job that has no access decision, while you edit it.

## Install

```sh
npm install --save-dev @spinajs/eslint-plugin-authz eslint typescript-eslint typescript
```

Peer dependencies: `eslint` `^9.0.0 || ^10.0.0`, `@typescript-eslint/parser` `^8.0.0`, `typescript` `>=4.8.4 <6.1.0`. `require-accessible` needs type information, so ESLint must run with the typescript-eslint parser and `parserOptions.projectService` (or `project`). The other four rules read the syntax tree only. The plugin needs a flat config: it does not read `.eslintrc` files.

## Features

| Feature | What it does |
| --- | --- |
| [Flat config setup](01-flat-config-setup.md) | Turn the rules on in `eslint.config.mjs`, with the type information one of them needs |
| [The `require-accessible` rule](02-require-accessible.md) | Report a multi-row query on an `@AccessResource` model that has no access decision |
| [The `require-access` rule](04-require-access.md) | Report an HTTP route that does not say who may call it |
| [The `no-raw-request` rule](05-no-raw-request.md) | Report a controller that skips argument validation; not in `configs.recommended` |
| [The `require-socket-access` rule](06-require-socket-access.md) | Report a socket command or event with no access or policy decorator |
| [The `require-handler-access` rule](07-require-handler-access.md) | Warn about a queue job that declares no permission and no reason to need none |
| [Detection helpers](03-detection-helpers.md) | Write your own lint rule about `@AccessResource` models with the exported helpers |
| [Recipes](recipes/README.md) | Step-by-step guides, from the first setup to fixing and suppressing findings |

## Quick start

```js title="eslint.config.mjs"
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import authz from '@spinajs/eslint-plugin-authz';

export default defineConfig(
  {
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser, parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  },
  // recommended sets no files: unscoped, it lints this .mjs file too, where require-accessible has no types and throws
  { ...authz.configs.recommended, files: ['**/*.ts'] },
);
```

```ts
import { Task } from './models/Task.js';

// Reported: a list of every task, whatever the caller may read
const all = await Task.where('status', 'open');

// Not reported: the access plan of 'task:read' filters the rows
const mine = await Task.where('status', 'open').accessible('task:read');
```

## Not in this package

The rules do not change your code: none has a fix. They do not check writes, such as `create()` or `update()` of a model. `require-accessible` is the edit-time half of a check. The run-time half is the query guard of `@spinajs/authz-orm`, which is off in production ([The runtime guard](../authz-orm/07-runtime-guard.md)).

## Related packages

- [`@spinajs/authz-orm`](../authz-orm/README.md): ships `@AccessResource`, `.accessible()`, `.unscoped()` and the run-time guard that `require-accessible` mirrors.
- [`@spinajs/authz`](../authz/README.md): `authz().runAs(SYSTEM, reason, fn)`, the engine and the access plans behind `.accessible()`.
- [`@spinajs/orm`](../orm/README.md): the model statics and query builder members that `require-accessible` follows.
