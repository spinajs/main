# Check the conversion from a script

A 2.x app often keeps shipping while its 3.0 upgrade is prepared, so its `rbac.*` config keeps changing. Run the conversion from a script in CI: it writes the files for review, prints the findings that need a person, and fails the build while keys are left to convert by hand.

## When to use

- The upgrade runs on a branch for weeks and the 2.x config still changes on the main line.
- Reviewers want the converted files and `authz-warnings.md` as build artifacts.
- You want a short list of the models to change (`@Owner()`, relations) instead of the whole warnings file.

## What you need

- Packages: `@spinajs/authz-convert` (an ES module; run the script as ESM).
- The compiled 2.x config dir, the exported role rows and the model sources, as in [Convert a 2.x app's `rbac` config to 3.0 config files](01-convert-an-app-config.md).

## Steps

1. Call `convert()` with the config dirs and the optional inputs. `readDbFacts()` reads the `--db` JSON file, `scanSources()` scans the model sources. All three throw `ConversionError` for input the converter refuses.
2. On `ConversionError`, print `problems`: every refused key of every layer, each prefixed with its layer. Nothing was converted.
3. Otherwise write `result.files` yourself. `convert()` writes nothing to disk.
4. Sort `result.findings` by `severity` and `code`, and return `result.exitCode`: `2` while any finding is `manual`.

```ts sample
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ConversionError, WARNINGS_FILE, convert, readDbFacts, scanSources } from '@spinajs/authz-convert';
import type { ConvertResult, Finding } from '@spinajs/authz-convert';

const MODEL_CODES = ['owner-relation', 'scope-relation', 'self-relation'];

const line = (f: Finding): string => `[${f.layer ?? 'all layers'}] ${f.path ?? '-'} (${f.code}): ${f.message}`;

export async function checkAuthzConversion(outDir: string): Promise<number> {
  let result: ConvertResult;
  try {
    result = await convert({
      dirs: ['lib/config'],
      db: readDbFacts('exports/rbac-facts.json'),
      src: scanSources('src'),
    });
  } catch (err) {
    if (!(err instanceof ConversionError)) throw err;
    for (const problem of err.problems) console.error(`refused: ${problem}`);
    return 1;
  }

  fs.mkdirSync(outDir, { recursive: true });
  for (const file of result.files) fs.writeFileSync(path.join(outDir, file.name), file.content, 'utf-8');

  const manual = result.findings.filter((f) => f.severity === 'manual');
  const models = result.findings.filter((f) => MODEL_CODES.includes(f.code));
  console.log(`${result.files.length - 1} config file(s) and ${WARNINGS_FILE} written to ${outDir}`);
  if (models.length > 0) console.log(`Models to check:\n${models.map(line).join('\n')}`);
  if (manual.length > 0) console.error(`Convert by hand:\n${manual.map(line).join('\n')}`);
  return result.exitCode;
}

export async function run(): Promise<void> {
  process.exit(await checkAuthzConversion('build/authz-convert'));
}
```

5. Call `run()` from a CI step and keep `build/authz-convert` as a build artifact.

## How it works

- `convert(opts)` is `loadLayers(opts.dirs)` followed by `convertLayers(layers, opts)`; the command `spinajs-authz-convert` is the same call wrapped in argument parsing and file writing. See [Library API](../06-library-api.md).
- A `Finding` holds `severity` (`manual`, `warning`, `info`), `code`, `message`, and `path` and `layer` when it is about one key and one layer. Findings about the whole run, such as `file-skipped` or `probe-failed`, carry no `layer`.
- `result.files` lists the files in layer order, common first; `authz-warnings.md` (`WARNINGS_FILE`) is always the last one.
- The codes in `MODEL_CODES` are the findings about relations: `owner-relation` is a warning when the model needs `@Owner()` and a note when `--src` found `@ResourceOwner()` on it. The codes are listed in [Findings and refusals](../05-findings-and-refusals.md#finding-codes).

## Variations

- **Use the command's own output.** `main(argv, log, error)` runs the CLI with your callbacks and returns its exit code; it never throws:

```ts sample
import { main } from '@spinajs/authz-convert';

export async function convertLikeTheCli(): Promise<number> {
  const out: string[] = [];
  const code = await main(['lib/config', '--out', 'build/authz-convert', '--force'], (l) => out.push(l), (l) => out.push(`ERROR ${l}`));
  console.log(out.join('\n'));
  return code;
}
```

- **Allow warnings, block only refusals.** Return `0` instead of `result.exitCode` while the team works through the manual list, and keep the artifact for review. The build still fails on a refusal, since nothing converts then.
- **Look at the layers first.** `loadLayers(dirs)` returns the common layer, `envs`, `view(env)`, the skipped files and the values computed per env, without converting anything ([Config loading and env layers](../02-config-loading-and-env-layers.md#examples)).

## Pitfalls

- **Running the script from another directory.** `convert()` imports the config files in this process and runs them again in child processes started in `process.cwd()`. Start the script from the app's root.
- **Writing straight into the config dir.** Reviewers then see generated keys mixed with hand edits. Write into a build dir and copy after review.
- **Reading `exitCode` only.** It says nothing about warnings. `roles-together`, `owner-relation` and `cookie-secret` are warnings: users who get the union of several roles, models that need `@Owner()`, a cookie secret to move into a secret reference.

## See also

- [Library API](../06-library-api.md)
- [Findings and refusals](../05-findings-and-refusals.md)
- [Convert a 2.x app's `rbac` config to 3.0 config files](01-convert-an-app-config.md)
- [Preview how 2.x grants become 3.0 roles](03-preview-grant-conversion.md)
