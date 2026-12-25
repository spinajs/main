# `@spinajs/eslint-plugin-orm`

ESLint rules for the SpinaJS ORM. The plugin has one rule, `typed-sql`. It checks the `sql` templates of `@spinajs/orm` against your models while you edit, and writes the row type each query returns.

## Install

```sh
npm i -D @spinajs/eslint-plugin-orm eslint typescript-eslint typescript
```

Peer dependencies: `eslint` `^9.0.0 || ^10.0.0` with a flat config, `@typescript-eslint/parser` `^8.0.0`, `typescript` `>=4.8.4 <6.1.0`. The rule needs no type information.

## Features

| Feature | What it does |
| --- | --- |
| [The `typed-sql` rule](01-typed-sql.md) | Check `sql` templates and write their row types; needs the manifest of `spinajs build` |
| [Recipes](recipes/README.md) | Step-by-step guides: set up the rule, fix what it reports, skip a query it cannot check |

## Quick start

```js title="eslint.config.mjs"
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import orm from '@spinajs/eslint-plugin-orm';

export default defineConfig(
  { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },
  { ...orm.configs.recommended, files: ['**/*.ts'] },
);
```

```sh
npx tsc -b
npx spinajs build
npx eslint --fix src
```

The rule reports a template that names an unknown table or column, returns another row than it declares, or declares no row. `--fix` writes the row type:

```ts
const q = sql`SELECT Id, Email FROM users`;
// fixed to
const q = sql<{ Id: number; Email: string }>`SELECT Id, Email FROM users`;
```

## Not in this package

It does not connect to a database: it reads the `app.manifest.json` that `spinajs build` writes. It does not check query builder calls, which TypeScript checks already.

## Related packages

- [`@spinajs/orm`](../orm/README.md): `sql` and `executeSql()` ([Typed raw SQL](../orm/17-sql-helpers.md#typed-raw-sql)).
- [`@spinajs/compiler`](../compiler/README.md): `spinajs build` writes the manifest, and `spinajs doctor` runs the same SQL checks on the whole app.
- [`@spinajs/eslint-plugin-authz`](../eslint-plugin-authz/README.md): the rules for access decisions.
