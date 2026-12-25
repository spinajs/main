# Run the upgrade

`spinajs upgrade --to 4` applies the [4.0 transforms](02-v4-transforms.md) to the source files of one package. `runTransforms()` does the same from a script.

## How it works

1. `runTransforms()` reads `tsconfig.json` in the working directory. Without one it rejects with `No tsconfig.json found in <dir>; run the upgrade from the package root`.
2. It takes the files that `tsconfig.json` selects (`files`, `include`, `exclude`), as if `allowJs` were on, so JavaScript and CommonJS files count too. `.d.ts` files and everything under `node_modules` are skipped.
3. It applies the transforms to each file in order: `lib-mjs-imports`, `esm-module-support`, `problem-json-note`, `http-middleware-hooks`.
4. When a transform throws, the file stays as it is on disk, the run goes on with the next file, and the result names the file and the transform.
5. A changed file is saved, unless the run is a dry run.

A second run changes nothing: a TODO that is already there is not written twice.

## Run it

1. Commit or set aside your changes, so that `git diff` shows only the codemods.
2. Install 4.x of the `@spinajs/*` packages and `@spinajs/codemods`. `lib-mjs-imports` reads the installed packages to learn which names they export.
3. Delete the compiled `lib/` folder. The CLI loads `lib/config` before it runs a command, and a compiled 3.x config file that calls `DI.setESMModuleSupport()` stops it with `DI.setESMModuleSupport is not a function`.
4. List the files that would change:

   ```sh
   npx spinajs upgrade --to 4 --dry-run
   ```

5. Run it without `--dry-run` and read `git diff`.
6. Work through the warnings of the run and the comments `git grep "TODO(spinajs-4)"` finds.
7. Compile the project and run its tests. When `@spinajs/log` or `@spinajs/fs` is not found, add it to your `package.json`: `@spinajs/validation`, and with it `@spinajs/orm`, no longer installs them.

The command writes these lines to the log:

| Line | Meaning |
| --- | --- |
| `would change <file>`, `changed <file>` | The file differs after the transforms |
| `<file>:<line> <message>` (warning) | Code a transform found and could not rewrite |
| `<file> left untouched: <transform> failed: <message>` (error) | A transform threw; nothing of this file was written |
| `no source files found: ...` (warning) | `tsconfig.json` selects no file, for example a root file with only `references` |
| `<n> file(s) changed, <n> failed, <n> to check by hand` | The totals |

A failed file sets exit code 1. Options and the other exit codes: [`upgrade`](../cli/08-command-reference.md#upgrade).

## Run it from a script

Use `runTransforms()` when the CLI cannot start in the project, for several packages at once, or for files outside `tsconfig.json`.

```ts sample title="scripts/upgrade.ts"
import { runTransforms, V4_TRANSFORMS } from '@spinajs/codemods';

async function upgrade(packages: string[], dryRun: boolean): Promise<void> {
  for (const cwd of packages) {
    const { changedFiles, failedFiles, warnings, scannedFiles } = await runTransforms({ cwd, transforms: V4_TRANSFORMS, dryRun });

    console.log(`${cwd}: ${changedFiles.length} of ${scannedFiles} files changed`);
    for (const w of warnings) console.log(`  ${w.file}:${w.line} ${w.message}`);
    for (const f of failedFiles) console.error(`  ${f.file}: ${f.transform} failed: ${f.error}`);
    if (failedFiles.length > 0) process.exitCode = 1;
  }
}

void upgrade(['packages/api', 'packages/worker'], !process.argv.includes('--write'));
```

### `RunOptions`

| Option | Type | Meaning |
| --- | --- | --- |
| `cwd` | `string` | The package root: the folder with `tsconfig.json`. Paths in the result are relative to it |
| `transforms` | `Transform[]` | What to apply, in this order. `V4_TRANSFORMS` holds the four of 4.0 |
| `dryRun` | `boolean` | `true` computes the result and writes nothing |
| `include` | `string[]` | Optional globs relative to `cwd`. They **replace** the file list of `tsconfig.json`, which must still exist |

### `RunResult`

| Member | Type | Meaning |
| --- | --- | --- |
| `changedFiles` | `string[]` | Changed files, sorted, with `/` as the separator |
| `failedFiles` | `FailedFile[]` | `{ file, transform, error }` for each file a transform threw on |
| `warnings` | `Warning[]` | `{ file, line, message }` for code that was found and left in place |
| `scannedFiles` | `number` | How many files were visited |

## Important behaviour

- **One `tsconfig.json`, no `references`.** In a monorepo with project references, run it in each package. A root `tsconfig.json` that only lists `references` selects no files.
- **Tests and scripts need to be selected.** A build config that excludes `test/` leaves the tests as they are. The command reads only `tsconfig.json`; use `include` in a script to reach other files.
- **`warnings` holds the rewrites that failed, not every TODO.** The notes of `problem-json-note` and `http-middleware-hooks` are only comments in the files.
- **A warning can come without a TODO.** A `typeof module` switch that cannot be collapsed is reported in the run only; write the list down.
- **Line numbers are those at the time of the warning.** A TODO inserted above moves the code down.
- **The command logs through `@spinajs/log`.** In a project where no config file and no entry of [`system.cli.imports`](../cli/01-running-the-cli.md#configuration) loads that package, it ends with `this.Log.info is not a function` after it has written the files. Use the script there.

## Related

- [The 4.0 transforms](02-v4-transforms.md)
- [Running the CLI](../cli/01-running-the-cli.md)
