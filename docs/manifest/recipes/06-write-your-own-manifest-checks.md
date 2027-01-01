# Write your own checks over the manifest

`spinajs doctor` and `manifest:diff` cover the common rules. A team rule of your own, such as "no write route may be anonymous" or "only the partner API may not break", needs a few lines of code: `@spinajs/manifest` exports the reader, the types and the diff, so a script can read every route, permission and schema of the app without starting it.

## When to use

- A review rule should run in CI and fail the build, and it is about routes, permissions, models or migrations.
- Only part of the API is public, and only changes to that part should block a pull request.
- A deploy step should refuse a manifest that is missing, stale or edited, before the app starts.

## What you need

- Packages: `@spinajs/manifest`
- A manifest written by `spinajs build` ([Build a manifest and boot from it](01-build-and-boot-from-a-manifest.md)); for a diff, two of them ([Fail a pull request on a breaking API change](03-fail-a-pull-request-on-breaking-api-changes.md))

## Steps

1. Read the manifest with `readManifest`. It validates the file against the bundled JSON Schema and throws `ManifestVersionError` for another `manifestVersion` and `ManifestValidationError`, with JSON paths, for a broken file. Pass the result through `publishedManifest` to keep only what the runtime serves: entries with `mountedBy` and controllers a subclass replaces are dropped.

2. Walk the entries. Each controller lists its routes, inherited ones included, with the method, the request path (`fullPath`), the parameters, the return type and the guards. This check fails when a write route, or its controller, is declared `@Public` or `@AllowAnonymous`:

```ts sample
import { publishedManifest, readManifest } from '@spinajs/manifest';
import type { ControllerEntry, RouteEntry } from '@spinajs/manifest';

const WRITES: ReadonlySet<RouteEntry['method']> = new Set(['post', 'put', 'patch', 'delete']);

function isOpen(controller: ControllerEntry, route: RouteEntry): boolean {
  return route.allowAnonymous === true || route.public !== undefined || controller.allowAnonymous === true || controller.public !== undefined;
}

async function main(): Promise<void> {
  const manifest = publishedManifest(await readManifest('app.manifest.json'));

  const open = manifest.controllers.flatMap((controller) =>
    controller.routes.filter((route) => WRITES.has(route.method) && isOpen(controller, route)).map((route) => `${route.method.toUpperCase()} ${route.fullPath} (${controller.className}.${route.handler})`),
  );

  for (const route of open) {
    console.log(`anonymous write route: ${route}`);
  }
  if (open.length > 0) {
    process.exitCode = 1;
  }
}

void main();
```

3. Gate a diff with your own rule. `diffManifest(base, head)` returns every change with its `section`, `kind`, `id`, `breaking` flag and `detail`; `renderMarkdown` turns it into the report `manifest:diff` prints. A route change has the id `METHOD fullPath`, in the `routes` and the `permissions` sections. This script writes the full report and fails only for breaking changes under `/partners/`:

```ts sample
import { writeFile } from 'node:fs/promises';
import { diffManifest, readManifest, renderMarkdown } from '@spinajs/manifest';
import type { Change } from '@spinajs/manifest';

const PUBLIC_PREFIX = '/partners/';

function touchesPublicApi(change: Change): boolean {
  if (change.section !== 'routes' && change.section !== 'permissions') {
    return false;
  }
  const path = change.id.split(' ')[1] ?? '';
  return path.startsWith(PUBLIC_PREFIX);
}

async function main(): Promise<void> {
  const [base, head] = await Promise.all([readManifest('base.manifest.json'), readManifest('head.manifest.json')]);
  const diff = diffManifest(base, head);
  await writeFile('diff.md', renderMarkdown(diff));

  const blocking = diff.changes.filter((change) => change.breaking && touchesPublicApi(change));
  for (const change of blocking) {
    console.log(`${change.kind} ${change.id}: ${change.detail ?? ''}`);
  }
  if (blocking.length > 0) {
    process.exitCode = 1;
  }
}

void main();
```

4. Compile the scripts with the app and run them in CI after `spinajs build`, as `node lib/checks/<name>.js`. Exit code `1` fails the step.

## How it works

- The manifest is plain JSON that follows the `Manifest` type of `@spinajs/manifest` (`manifestVersion: 2`). Readers ignore fields they do not know, so a check keeps working when a newer compiler adds sections.
- `fullPath` is the path the route answers at, without the global `http.controllers.route.prefix`.
- A controller entry merges the routes and guards of its base classes (`bases`), so a route a subclass inherits is checked under the subclass's path.
- `diffManifest` applies `publishedManifest` to both sides itself and sorts the changes by section, id and kind, so two runs over the same pair give the same result.

See [Runtime](../04-runtime-modes.md#runtime), [Inherited routes and compiler upgrades](../diff-and-ci.md#inherited-routes-and-compiler-upgrades) and [Manifest format](../01-manifest-format.md) for every field.

## Variations

- **Refuse a bad manifest before the start.** `loadRuntimeManifest` is what the boot calls. In `require` it throws `ManifestMissing` for a missing file and an error for a file whose hash does not match its content; `validate: true` also checks the JSON Schema:

```ts sample
import { loadRuntimeManifest } from '@spinajs/manifest';

const manifest = loadRuntimeManifest({ path: 'app.manifest.json', mode: 'require', validate: true });
console.log(`manifest ${manifest?.hash ?? 'none'} is intact`);
```

- **Fail on widening in a script.** `failsOn(diff, 'widening')` gives the same answer as `manifest:diff --fail-on widening`.
- **Other sections.** `models` (tables, columns, relations), `migrations`, `schedules`, `commands`, `socketControllers`, `configModules` and the `authz`, `tenancy`, `cacheModels` and `personalData` sections are read the same way ([Authorization facts](../07-recorded-facts.md#authorization-facts), [Tenancy facts](../07-recorded-facts.md#tenancy-facts), [Personal data](../07-recorded-facts.md#personal-data)).

## Pitfalls

- **Reading `JSON.parse` output directly.** It skips the version and schema check. Use `readManifest`, or `readManifestObject` for a value you already parsed.
- **Checking entries the app does not serve.** Without `publishedManifest`, a class listed with `mountedBy` (outside `system.dirs`) is reported as if it were served.
- **Expecting the policy matrix.** `diffManifest(base, head)` without `options.permissions` has no `authz permissions` rows. The CLI computes them with `@spinajs/authz-verify` when both manifests carry a policy IR.
- **Duplicating doctor.** An unguarded route is already `HTTP002` and an unregistered token `DI001`. Write a script only for rules `spinajs doctor` does not have ([Rules](../../compiler/doctor.md#rules)).

## See also

- [Tools over a manifest](../03-tools-over-a-manifest.md)
- [Manifest diff and CI](../diff-and-ci.md)
- [spinajs doctor](../../compiler/doctor.md)
- [Gate a CI pipeline on spinajs commands](../../cli/recipes/08-gate-ci.md)
- [Fail a pull request on a breaking API change](03-fail-a-pull-request-on-breaking-api-changes.md)
