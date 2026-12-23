# Doctor API

The functions behind [`spinajs doctor`](doctor.md). Use them to run the rules from a script, to add rules of your own or to print findings in the same formats.

## How it works

1. `createDoctorContext` collects what a rule may read besides the manifest.
2. `doctorRulesFor` returns the built-in rules and those of the app's [compiler plugins](06-compiler-plugins.md#doctor-rules).
3. `runDoctor` runs the rules and sorts the findings by severity, file, line and code.
4. `formatDiagnostics` turns them into lines, `summarize` into counts.

```ts sample
import { createDoctorContext, doctorRulesFor, formatDiagnostics, ownFinding, runDoctor, summarize } from '@spinajs/compiler';
import { readManifest } from '@spinajs/manifest';

export async function doctor(appRoot: string): Promise<number> {
  const manifest = await readManifest(`${appRoot}/app.manifest.json`);
  const ctx = createDoctorContext(manifest, { cwd: appRoot });
  const { rules, diagnostics } = await doctorRulesFor(appRoot);

  const findings = [...diagnostics, ...runDoctor(manifest, ctx, rules)];
  const own = ownFinding(manifest, ctx.ownPackages);
  for (const line of formatDiagnostics(findings, 'text', own)) process.stdout.write(`${line}\n`);
  return summarize(findings, own).error > 0 ? 1 : 0;
}
```

## Functions

| Function | Returns |
| --- | --- |
| `createDoctorContext(manifest, { cwd, config? })` | A `DoctorContext`. Pass `config`, the merged configuration, to turn on the rules that need [`--config`](doctor.md#rules) |
| `doctorRulesFor(appRoot)` | A `DoctorRules`, `{ rules, diagnostics }`: `DEFAULT_RULES` plus the plugin rules, and the errors of plugins that could not be loaded |
| `runDoctor(manifest, ctx, rules?)` | The findings. `rules` defaults to `DEFAULT_RULES` |
| `formatDiagnostics(diagnostics, format, own?)` | Lines in the format `text`, `json` or `github`, see [Output formats](doctor.md#output-formats). `text` and `json` include the summary |
| `summarize(diagnostics, own?)` | A `DiagnosticSummary`, `{ error, warning, info, packageWarning }`. `packageWarning` counts the warnings `own` rejects; `warning` leaves them out |
| `summaryText(summary)` | `2 error(s), 1 warning(s), 1 info` |
| `ownFinding(manifest, ownPackages?)` | A function that says whether a finding is the app's to fix. A finding without a source is |
| `readOwnPackages(appRoot)` | `spinajs.doctor.ownPackages` of the app's `package.json`, `[]` when it is missing or not a list |
| `packageMark(diagnostic, own, at?)` | ` (from package <name>)` for a finding that is not the app's own, else an empty string |

Without `own`, every finding counts as the app's.

## Write a rule

A rule is an object. `code` names its findings, `describe` says what holds when there are none, and `run` returns the findings.

```ts sample
import { diagnostic } from '@spinajs/compiler-api';
import type { DoctorRule } from '@spinajs/compiler';

export const scheduleNamesHaveArea: DoctorRule = {
  code: 'APP003',
  describe: 'Every schedule of the app is named <area>.<task>',
  run: (manifest) =>
    manifest.schedules
      .filter((s) => s.source.package === manifest.app.name && !s.name.includes('.'))
      .map((s) => diagnostic('APP003', 'warning', `Schedule ${s.name} names no area`, s.source)),
};
```

A rule reads two things: the manifest and the context.

| `DoctorContext` | Meaning |
| --- | --- |
| `cwd` | The folder given to `createDoctorContext` |
| `config` | The merged configuration, or `undefined`. Read a path with `configAt(ctx.config, 'db.Connections')` of `@spinajs/compiler-api` |
| `fileExists(path)` | Whether a file exists; a relative path is taken from `cwd` |
| `fragmentMtime(pkg)`, `libMtime(pkg)` | Modification times of a dependency's fragment and of its built entry |
| `sqlDialects` | `spinajs.orm.dialects` of the app's `package.json` |
| `ownPackages` | `spinajs.doctor.ownPackages` of the app's `package.json` |

A rule that throws does not stop the others: it becomes one error `Rule <code> failed: <message>`.

To run it, put it into the list of `runDoctor`, or ship it in the `doctorRules` of a [compiler plugin](06-compiler-plugins.md#doctor-rules). A full example with a script and CI is [Add your own rule to the doctor](recipes/05-add-a-doctor-rule.md).

## Related

- [spinajs doctor](doctor.md)
- [`@spinajs/compiler-api`](../compiler-api/README.md): `diagnostic()` and `configAt()`
