# `@spinajs/eslint-plugin-authz`

ESLint rules for SpinaJS authorization. They report a query, route, socket handler or queue job that has no access decision, while you edit it.

| Rule | Reports | In `configs.recommended` |
| --- | --- | --- |
| [`require-accessible`](02-require-accessible.md) | A multi-row query on an `@AccessResource` model without `.accessible(permission)`, `.unscoped(reason)` or an enclosing `runAs(SYSTEM, reason)` | `error` |
| [`require-access`](04-require-access.md) | An http route with no `@Access`, `@Policy`, `@AllowAnonymous` or `@Public` on it or on its class | `error` |
| [`require-socket-access`](06-require-socket-access.md) | A socket `@Command` or `@OnEvent` with no `@SocketAccess`, `@SocketPolicy` or `@SocketPolicyGroup`, which the socket server refuses | `error` |
| [`require-handler-access`](07-require-handler-access.md) | A queue job that declares neither `@Job({ access })` nor `@SystemTask(reason)` | `warn` |
| [`no-raw-request`](05-no-raw-request.md) | A controller that takes `@Req()` or `@Res()`, or calls `bodyField()`, so its input skips route-argument validation | not set |

The plugin does **not** change code: no rule has a fix. It does **not** check writes. It needs ESLint 9 or 10 with a flat config; it does **not** read `.eslintrc` files. `require-accessible` is the edit-time half of a check. The run-time half is the query guard of `@spinajs/authz-orm`, which is off in production ([The runtime guard](../authz-orm/07-runtime-guard.md)).

## Install

```sh
npm install --save-dev @spinajs/eslint-plugin-authz eslint typescript-eslint typescript
```

Peer dependencies: `eslint` `^9.0.0 || ^10.0.0`, `@typescript-eslint/parser` `^8.0.0`, `typescript` `>=4.8.4 <6.1.0`. `require-accessible` needs type information, so ESLint must run with the typescript-eslint parser and `parserOptions.projectService` (or `project`). The other four rules read the syntax tree only.

## Features

| Feature | What it does |
| --- | --- |
| [Flat config setup](01-flat-config-setup.md) | The default export, `configs.recommended` and `rules`, wired into `eslint.config.mjs` with type information. |
| [The `require-accessible` rule](02-require-accessible.md) | What the rule reports and why, what it exempts, the `resources` option, its messages, how to suppress it and what it misses. |
| [The `require-access` rule](04-require-access.md) | Which route methods it reports, what guards them, the `routeDecorators` and `guardDecorators` options, and how it relates to the boot report of `@spinajs/authz-http`. |
| [The `no-raw-request` rule](05-no-raw-request.md) | `@Req()`/`@Res()` parameters and `bodyField()` calls in controllers, the `decorators` and `functions` options, and the one exception in this repository. |
| [The `require-socket-access` rule](06-require-socket-access.md) | Which socket commands and events it reports, what guards them, the `guardDecorators` option, and how it relates to the socket server's default deny. |
| [The `require-handler-access` rule](07-require-handler-access.md) | Which queue jobs it reports, what `@Job({ access })` and `@SystemTask(reason)` declare, and how to raise it to an error. |
| [Detection helpers](03-detection-helpers.md) | `isAccessResourceClass()`, `primaryKeyOf()` and the member sets the rule uses, for rules of your own. |

## Recipes

Step-by-step guides from setup to fixing and suppressing findings: [eslint-plugin-authz recipes](recipes/README.md).

## Quick start

```js
// eslint.config.mjs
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

## Related packages

- [`@spinajs/authz-orm`](../authz-orm/README.md): ships `@AccessResource`, `.accessible()`, `.unscoped()` and the run-time guard this rule mirrors.
- [`@spinajs/authz`](../authz/README.md): `authz().runAs(SYSTEM, reason, fn)`, the engine and the access plans behind `.accessible()`.
- [`@spinajs/orm`](../orm/README.md): the model statics and query builder members the rule follows.
