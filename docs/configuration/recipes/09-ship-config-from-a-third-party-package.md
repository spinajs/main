# Ship config from a third-party package

Your package `@acme/billing` brings default settings that every app using it should load. The configuration finds config files of `@spinajs/*` packages on its own, but not of a package with another name. Register the package's config dir when the package is imported, and the configuration loads it as a package dir: below the app's files, with or without a manifest, in an app and under the `spinajs` bin.

## When to use

- A package outside the `@spinajs` scope ships defaults, permissions, roles or command dirs in `lib/config/`.
- Every app that installs the package should get them without listing a path.
- The package may sit anywhere: hoisted, nested in `node_modules`, or a workspace member.

## What you need

- Packages: `@spinajs/configuration`, `@spinajs/di`
- A package outside the `@spinajs` scope, with its config files compiled to `lib/config/`. `@spinajs/*` packages are found without a registration, and registering one throws `InvalidOperation`.

## Steps

1. Put the package's config files in `src/config/`, built to `lib/config/`. They have the shape of any config file. Only the built files are read, so build the package before you run its tests. Paths in `system.dirs.*` are absolute; compute them from the file's own URL:

```ts
// src/config/billing.ts
import { fileURLToPath } from 'node:url';

const billing = {
  billing: {
    currency: 'EUR',
    invoiceDueDays: 14,
    reminderDays: [7, 14],
  },
  authz: {
    permissions: { 'billing:read': { list: true }, 'billing:refund': {} },
  },
  system: {
    // lib/cli, seen from lib/config/billing.js
    dirs: { cli: [fileURLToPath(new URL('../cli', import.meta.url))] },
  },
};

export default billing;
```

2. Register the built config dir at import and from a bootstrapper. The path comes from the module URL, so it holds wherever the package is installed. `'../lib/config'` is the built dir from `src/bootstrap.ts` and from `lib/bootstrap.js` alike:

```ts
// src/bootstrap.ts
import { fileURLToPath } from 'node:url';
import { Bootstrapper, Injectable } from '@spinajs/di';
import { registerPackageConfigDir } from '@spinajs/configuration';

const BILLING_CONFIG_DIR = { package: '@acme/billing', dir: fileURLToPath(new URL('../lib/config', import.meta.url)) };

// At import: an import that comes after the configuration loaded is noticed in every entry.
registerPackageConfigDir(BILLING_CONFIG_DIR);

// A module's top level runs once per process; the Bootstrapper registers again in a container that was cleared.
@Injectable(Bootstrapper)
export class BillingConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerPackageConfigDir(BILLING_CONFIG_DIR);
  }
}
```

3. Export it from the package entry, so importing the package registers the dir:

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
  E->>R: import '@acme/billing' registers '<package>/lib/config'
  E->>B: bootstrap()
  B->>R: the same registration, a no-op
  E->>C: DI.resolve(Configuration)
  C->>C: read @spinajs package dirs, then registered dirs, then app dirs
  C-->>E: merged configuration
```

- The registered dir joins the package layer, after the `@spinajs` dirs, in registration order (row 3 of [Search directories](../03-config-files.md#search-directories)). Its arrays concatenate with other packages' arrays.
- A dir that does not exist is skipped. A `branches/` folder in it is an ordinary folder, as in any package dir.
- With a manifest, the files the manifest lists for `@acme/billing` (`packages[].configFiles`) load from under the registered dir; a listed file whose real path lies outside that dir is skipped. A package the manifest does not list has its dir globbed in `prefer` mode and fails the load in `require` mode. See [With a manifest](../03-config-files.md#with-a-manifest).
- A config file that imports the package registers the dir while the configuration loads. The load then reads its sources once more, so nothing is read partly. An `onConfigLoad()` hook then runs twice on the same module object: it must not add to an array each time it runs.
- Under the `spinajs` bin the package comes in through a config file or a module that `system.cli.imports` lists. The bin reloads the configuration after each module that registered a dir, before it runs the command. When only a command file imports the package, its values are loaded too, but its commands are not listed. See [Running the CLI](../../cli/01-running-the-cli.md#how-it-works).

## Variations

- **Schema and dir in one bootstrapper.** Register the package's configuration schema in the same `bootstrap()`, after the dir. While the dir waits for a reload, the schema is checked by that reload, over the package's own defaults. See [Who runs bootstrappers](../../di/10-service-lifecycle.md#who-runs-bootstrappers).
- **A CommonJS package.** Compute the dir with `join(__dirname, '..', 'lib', 'config')`, and the command dir in the config file with `join(__dirname, '..', 'cli')`.
- **An optional subpath.** A package registers one dir. A subpath such as `@acme/billing/tenancy` that needs its own settings registers them as a [`__configuration__` value](../04-custom-configuration-sources.md#the-__configuration__-value) in its module.
- **An entry with a late import.** An entry that imports the package after `DI.resolve(Configuration)` calls `await configuration.load()` after the import, before it starts the server. That holds with or without a later bootstrapper pass, because the package registers at import.
- **Tests.** Register in a child container, so tests do not see each other's registrations: `registerPackageConfigDir(entry, container)`. `registeredPackageConfigDirs(container)` lists what its `Configuration` reads.

## Pitfalls

- **Reads throw after a late import.** `get()` throws `InvalidOperation` `Configuration was loaded before @acme/billing registered its config dir. ...` when the package is first imported after the load. Import it at the top of the entry, as in step 4. `await configuration.load()` after the last import also ends the state, but use it only before the app serves; see [Import the package before the app serves](../03-config-files.md#import-the-package-before-the-app-serves).
- **Registered only from a bootstrapper.** When the package is first imported after the last bootstrapper pass, that bootstrapper never runs: nothing throws, and the package's config is missing. Register at import too, as in step 2.
- **Relative `dir`.** A `dir` that is not absolute throws `InvalidArgument`. Build it from `import.meta.url`, not from the working directory.
- **One dir per package.** Registering `@acme/billing` again with the same `dir` does nothing; with another `dir` it throws `InvalidOperation`.
- **Arrays replace in the app.** An app file that sets `billing.reminderDays` replaces the package's array, unless the path is a composed array such as `system.dirs.*`. See [Arrays](../01-configuration-service.md#arrays).

## See also

- [Config files: packages outside the `@spinajs` scope](../03-config-files.md#packages-outside-the-spinajs-scope)
- [Service lifecycle: who runs bootstrappers](../../di/10-service-lifecycle.md#who-runs-bootstrappers)
- [Give your module a validated config section](01-validated-config-section.md)
