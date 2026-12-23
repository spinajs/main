# Write a transform

A transform of your own runs in the same pass as those of SpinaJS: the same file list, dry run, failure handling and warnings. Use it for a rename in a company package that all your services import.

## How it works

`runTransforms()` calls `apply(project, file, report)` once per file and transform, in list order. Each transform sees what the one before it left.

| Member | Type | Meaning |
| --- | --- | --- |
| `name` | `string` | Shown as `transform` in `failedFiles` |
| `description` | `string` | One line on what it does |
| `apply(project, file, report?)` | returns `boolean` | Edits the ts-morph `SourceFile` in memory. Return `true` when it changed the file |

`report(node, message)` adds a `Warning` with the file and the line of `node`. Call it for code you found and cannot rewrite safely.

## Example

The transform moves imports of `@acme/logger/old` to `@acme/logger` and reports default imports, which the new module does not have.

```ts sample title="scripts/rename-logger.ts"
import { runTransforms, V4_TRANSFORMS, type Transform } from '@spinajs/codemods';

export const renameLogger: Transform = {
  name: 'rename-logger',
  description: 'Imports of @acme/logger/old go to @acme/logger',
  apply(_project, file, report) {
    let changed = false;
    for (const declaration of file.getImportDeclarations()) {
      if (declaration.getModuleSpecifierValue() !== '@acme/logger/old') continue;
      if (declaration.getDefaultImport()) {
        report?.(declaration, '@acme/logger has no default export; import { Logger }');
        continue;
      }
      declaration.setModuleSpecifier('@acme/logger');
      changed = true;
    }
    return changed;
  },
};

void runTransforms({ cwd: process.cwd(), transforms: [...V4_TRANSFORMS, renameLogger], dryRun: false }).then((result) => console.log(result));
```

## Important behaviour

- **A file is saved only when a transform returned `true`.** An edit with `return false` is lost.
- **Do not save in `apply()`.** `runTransforms()` saves the file after all transforms, and not at all in a dry run.
- **A throw drops the whole file.** The edits of the transforms before it are dropped too, with their warnings.
- **Make it safe to run twice.** Check for the result before you write it, as you may run the upgrade again after a fix.
- **Imports are not followed.** The project holds only the visited files, so a type from another package has no declaration unless you add its file with `project.addSourceFileAtPathIfExists()`.

## Related

- [Run the upgrade](01-run-the-upgrade.md)
- [ts-morph documentation](https://ts-morph.com)
