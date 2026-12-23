# Add your own rule to the doctor

Your team has rules the framework does not know: every route under `/admin` checks a permission, every create route is idempotent. The manifest already lists every route with its guards, so such a rule is a short function. Run it next to the built-in rules from a script, with the same output formats and exit code as `spinajs doctor`.

## When to use

- A convention should fail CI instead of living in a review checklist.
- You want one report with the built-in findings and your own, in the GitHub annotation format.

## What you need

- Packages: `@spinajs/compiler` and `@spinajs/manifest` as dev dependencies
- A manifest written by `spinajs build`: see [Find and fix wiring mistakes with spinajs doctor](01-fix-doctor-findings.md)

## Steps

1. Write the rule and the script. A rule is `{ code, describe, run(manifest, ctx) }` and returns a list of diagnostics. `runDoctor` takes the rules to run as its third argument; spread `DEFAULT_RULES` to keep the built-in ones.

```ts sample
import { createDoctorContext, DEFAULT_RULES, formatDiagnostics, runDoctor, summarize, type DoctorFormat, type DoctorRule } from '@spinajs/compiler';
import { readManifest, type Diagnostic } from '@spinajs/manifest';

const adminRoutesCheckAccess: DoctorRule = {
  code: 'APP001',
  describe: 'Every route under /admin checks a permission with @Access',
  run(manifest) {
    const out: Diagnostic[] = [];
    for (const controller of manifest.controllers) {
      for (const route of controller.routes) {
        if (!route.fullPath.startsWith('/admin')) continue;
        if ((route.access?.length ?? 0) > 0 || (controller.access?.length ?? 0) > 0) continue;
        out.push({
          code: 'APP001',
          severity: 'error',
          message: `${controller.className}.${route.handler} (${route.method.toUpperCase()} ${route.fullPath}) has no @Access`,
          // an inherited route is fixed on the subclass, not in the base it came from
          source: route.inheritedFrom ? controller.source : route.source,
        });
      }
    }
    return out;
  },
};

const createRoutesAreIdempotent: DoctorRule = {
  code: 'APP002',
  describe: 'Every POST route of the app is marked @Idempotent',
  run(manifest) {
    return manifest.controllers.flatMap((controller) =>
      controller.routes
        .filter((route) => route.method === 'post' && route.idempotency === undefined && route.source.package === manifest.app.name)
        .map((route): Diagnostic => ({
          code: 'APP002',
          severity: 'warning',
          message: `${controller.className}.${route.handler} (POST ${route.fullPath}) can run twice when a client retries; add @Idempotent()`,
          source: route.source,
        })),
    );
  },
};

async function main(): Promise<void> {
  const format = (process.argv[2] ?? 'text') as DoctorFormat;
  const manifest = await readManifest('app.manifest.json');
  const ctx = createDoctorContext(manifest, { cwd: process.cwd() });
  const diagnostics = runDoctor(manifest, ctx, [...DEFAULT_RULES, adminRoutesCheckAccess, createRoutesAreIdempotent]);

  for (const line of formatDiagnostics(diagnostics, format)) {
    process.stdout.write(`${line}\n`);
  }
  if (summarize(diagnostics).error > 0) {
    process.exitCode = 1;
  }
}

void main();
```

2. Compile the script with the app (for example as `src/tools/doctor.ts`), build the manifest, and run the script from the app's folder in place of `spinajs doctor`:

```bash
npm run build
npx spinajs build
node lib/tools/doctor.js github
```

```text
::error file=src/controllers/admin/users.ts,line=18,col=3,title=APP001::AdminUsersController.ban (POST /admin/users/:id/ban) has no @Access
::warning file=src/controllers/orders.ts,line=40,col=3,title=APP002::OrdersController.create (POST /orders) can run twice when a client retries; add @Idempotent()
```

## How it works

`readManifest` reads `app.manifest.json` and validates it against the manifest JSON Schema. `createDoctorContext` gives the rules what they may read besides the manifest: the working directory, file and fragment timestamps (for `BLD001`), and the app's `package.json` settings `spinajs.orm.dialects` and `spinajs.doctor.ownPackages`. `runDoctor` runs every rule and sorts the result by severity, file, line and code; a rule that throws becomes one error diagnostic `Rule <code> failed: …` and the other rules still report. `formatDiagnostics` renders `text`, `json` or `github`, the formats of `spinajs doctor --format`.

Everything a rule can check is in the manifest: services and their injections, controllers with routes, guards and argument types, models, schedules, commands, queue messages, configuration usages, `sql` templates. The shape is documented in [`@spinajs/manifest`](../../manifest/README.md).

## Variations

- **Ship the rule with a package.** When several apps need the rule, put it into `doctorRules` of a compiler plugin. `spinajs doctor` then runs it in every app that allows the plugin, and needs no script. See [Compiler plugins](../06-compiler-plugins.md#doctor-rules).
- **Only your rules.** Pass your own list, `runDoctor(manifest, ctx, [adminRoutesCheckAccess])`, and keep `spinajs doctor` for the built-in ones.
- **Rules that read configuration.** Pass the merged configuration as `createDoctorContext(manifest, { cwd, config })`; inside a rule read it from `ctx.config`. Built-in rules that `spinajs doctor --config` turns on use the same field.
- **Fail on warnings.** Check `summarize(diagnostics, ownFinding(manifest, ctx.ownPackages)).warning` too. `ownFinding` leaves out the warnings of installed packages, as `spinajs doctor --fail-on warning` does.

## Pitfalls

- **Keep rules pure.** A rule gets the manifest and the context, and nothing else: no file reads, no environment, no network. The same manifest then gives the same report on every machine.
- **`fullPath` has no global prefix.** It is the path without `http.controllers.route.prefix`; compare against the path as your controllers declare it.
- **A stale manifest.** The script checks what the last `spinajs build` wrote. Run the build first in the same CI job.
- **Codes of your own.** Use a prefix the framework does not use (`APP`, your team's name), so a finding is never mistaken for a built-in one and its documentation.

## See also

- [spinajs doctor](../doctor.md)
- [Output formats](../doctor.md#output-formats)
- [`@spinajs/manifest`](../../manifest/README.md)
- [Gate a CI pipeline on spinajs commands](../../cli/recipes/08-gate-ci.md)
