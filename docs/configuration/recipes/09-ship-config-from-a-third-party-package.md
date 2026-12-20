# Ship config from a third-party package

Your package `@acme/billing` brings default settings that every app using it should load. The configuration finds config files of `@spinajs/*` packages on its own, but not of a package with another name. Register the package's config dir from a `Bootstrapper`, and the configuration loads it as a package dir: below the app's files, with or without a manifest.

## When to use

- A package outside the `@spinajs` scope ships defaults, permissions, roles or command dirs in `lib/config/`.
- Every app that installs the package should get them without listing a path.
- The package may sit anywhere: hoisted, nested in `node_modules`, or a workspace member.

## What you need

- Packages: `@spinajs/configuration`, `@spinajs/di`
- A package built as an ES module, with its config files compiled to `lib/config/`.

## Steps

1. Put the package's config files in `src/config/`, built to `lib/config/`. They have the shape of any config file:

```ts sample title="src/config/billing.ts"
const billing = {
  billing: {
    currency: 'EUR',
    invoiceDueDays: 14,
    reminderDays: [7, 14],
  },
};

export default billing;
```

2. Add a bootstrapper that registers the built config dir. Compute the path from the module URL, so it holds wherever the package is installed:

```ts
// src/bootstrap.ts, built to lib/bootstrap.js next to lib/config/
import { fileURLToPath } from 'node:url';
import { Bootstrapper, Injectable } from '@spinajs/di';
import { registerPackageConfigDir } from '@spinajs/configuration';

@Injectable(Bootstrapper)
export class BillingConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerPackageConfigDir({ package: '@acme/billing', dir: fileURLToPath(new URL('./config', import.meta.url)) });
  }
}
```

3. Export it from the package entry, so importing the package registers the bootstrapper:

```ts
// src/index.ts
export * from './bootstrap.js';
```

4. In the app, import the package at the top of the entry, before the first bootstrapper pass, then resolve the configuration:

```ts
// src/index.ts of the app
import '@acme/billing';
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';

for (const b of DI.resolve(Array.ofType(Bootstrapper))) {
  await b.bootstrap();
}

const configuration = await DI.resolve(Configuration);
console.log(configuration.get('billing.currency')); // EUR
```

An app that needs another value sets it in its own config file, `config/billing.js` with `{ billing: { currency: 'PLN' } }`. App files always win over package files.

## How it works

```mermaid
sequenceDiagram
  participant E as App entry
  participant B as BillingConfigBootstrapper
  participant R as registerPackageConfigDir
  participant C as Configuration
  E->>E: import '@acme/billing' (registers the bootstrapper)
  E->>B: bootstrap()
  B->>R: { package: '@acme/billing', dir: '<package>/lib/config' }
  E->>C: DI.resolve(Configuration)
  C->>C: read @spinajs package dirs, then registered dirs, then app dirs
  C-->>E: merged configuration
```

- The registered dir joins the package layer, after the `@spinajs` dirs, in registration order (row 3 of [Search directories](../03-config-files.md#search-directories)). Its arrays concatenate with other packages' arrays.
- A dir that does not exist is skipped. A `branches/` folder in it is an ordinary folder, as in any package dir.
- With a manifest, the files the manifest lists for `@acme/billing` (`packages[].configFiles`) load from under the registered dir; a listed file whose real path lies outside that dir is skipped. A package the manifest does not list with `configFiles` has its dir globbed. See [With a manifest](../03-config-files.md#with-a-manifest).
- A reload (`configuration.load()`) throws nothing by itself and reads the registered dirs again.

## Variations

- **Schema and dir in one bootstrapper.** Register the package's configuration schema in the same `bootstrap()`, next to the dir. See [Who runs bootstrappers](../../di/10-service-lifecycle.md#who-runs-bootstrappers).
- **Register at module import.** A top-level `registerPackageConfigDir()` call in a module the package entry imports works when the app imports the package before the configuration starts to load, as in step 4. When a config file imports the package, the call runs during the load and fails the boot (see [Pitfalls](#pitfalls)). A late bootstrapper throws only if a later bootstrapper pass still runs it. When its module is first imported after the last pass (only a controller, a lazily loaded module or a command file imports the package), it never runs, and the package's config is missing without an error. Import the package at the top of the entry, as in step 4.
- **Commands.** A `system.dirs.cli` entry in the registered dir's config adds the package's commands to a `Cli` the app runs from its own entry. Compute it from the config file's module URL: `fileURLToPath(new URL('../cli', import.meta.url))`. The `spinajs` bin does not load registered dirs; see [Pitfalls](#pitfalls).
- **Tests.** `registeredPackageConfigDirs()` lists the registrations in order. `resetPackageConfigDirs()` is a test seam: it forgets every registration and that the configuration has loaded, so the next test boots fresh.

## Pitfalls

- **Registered too late.** A new package is accepted only until the first configuration load begins. What happens otherwise depends on the form:
  - Registration at module import, and a config file imports the package: the call throws `InvalidOperation` (`... while the configuration loads ...`), that config file fails to load, and `DI.resolve(Configuration)` rejects with `InvalidConfiguration` `Cannot load configuration file <file>: ...`, whose `cause` is the `InvalidOperation`.
  - A bootstrapper whose module only a config file or a later import step imports: when a later bootstrapper pass runs it, it throws `InvalidOperation` `... after the configuration has loaded, so its config files would not be read: import @acme/billing in the app's entry before the bootstrappers run`.
  - A bootstrapper whose module is first imported after the last pass never runs: nothing throws, and the package's config is missing.
  - In both cases the fix is step 4: import the package at the top of the app's entry.
- **Relative `dir`.** A `dir` that is not absolute throws `InvalidArgument`. Build it from `import.meta.url`, not from the working directory.
- **One dir per package.** Registering `@acme/billing` again with the same `dir` does nothing; with another `dir` it throws `InvalidOperation`.
- **Arrays replace in the app.** An app file that sets `billing.reminderDays` replaces the package's array, unless the path is a composed array such as `system.dirs.*`. See [Arrays](../01-configuration-service.md#arrays).
- **The `spinajs` bin.** It imports no app module before its first bootstrapper pass, so the registered dir never loads there:
  - The package's commands run without its config values: no defaults, no permissions. Listing its command dir in the app's own `system.dirs.cli` makes the commands visible and nothing more.
  - When the package, or a module that imports it, is listed in `system.cli.imports` or imported by a config file, the registration is refused and the bin exits with `-1`. A bootstrapper fails with the `InvalidOperation`. A registration at module import fails with `Cannot import <entry> ( system.cli.imports ): ...` or, for a config-file import, with `InvalidConfiguration` `Cannot load configuration file <file>: ...`; both carry the `InvalidOperation` message. Nothing inside the bin avoids it.

## See also

- [Config files: packages outside the `@spinajs` scope](../03-config-files.md#packages-outside-the-spinajs-scope)
- [Service lifecycle: who runs bootstrappers](../../di/10-service-lifecycle.md#who-runs-bootstrappers)
- [Give your module a validated config section](01-validated-config-section.md)
