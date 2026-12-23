# `@spinajs/codemods`

Codemods for a SpinaJS major upgrade. They rewrite the source of an application or a package from 3.x to 4.x: imports of `lib/mjs` paths, the CommonJS switch in config files, and calls that 4.x removed. Where a change needs a decision, they write a `// TODO(spinajs-4)` comment above the code instead.

You run them once, with [`spinajs upgrade`](../cli/08-command-reference.md#upgrade) or from a script. They work on source text through [ts-morph](https://ts-morph.com). They do **not** change `package.json`, install packages, compile, or edit JSON and SQL files.

## Install

```sh
npm install --save-dev @spinajs/codemods
```

## Features

| Feature | What it does |
| --- | --- |
| [Run the upgrade](01-run-the-upgrade.md) | `spinajs upgrade --to 4` and `runTransforms()`: which files are visited, the dry run, warnings, failed files and exit codes |
| [The 4.0 transforms](02-v4-transforms.md) | What each of the four transforms changes and what it leaves for you, with the code before and after |
| [Write a transform](03-write-a-transform.md) | The `Transform` interface, for a codemod of your own that runs in the same pass |

## Quick start

Commit your work first, then run this in the folder that holds `tsconfig.json`:

```sh
npx spinajs upgrade --to 4 --dry-run   # list the files that would change
npx spinajs upgrade --to 4             # rewrite them
git diff
```

Then find what is left for you:

```sh
git grep "TODO(spinajs-4)"
```

## Related packages

- [`@spinajs/cli`](../cli/README.md): ships the `upgrade` command.
- [What's new in 4.0](../whats-new-4.0.md): the changes of the release, including those no codemod covers.
