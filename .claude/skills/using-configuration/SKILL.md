---
name: using-configuration
description: Use when a package adds configuration keys, defaults or a schema, reads config or environment values, takes secrets, picks an implementation by config, ships a config directory, or sets config in tests.
---

# Using @spinajs/configuration in another package

For editing `packages/configuration` itself, read its `CLAUDE.md` instead.

1. Look for a key that already holds the setting: `graphify query "<setting> configuration schema"`. Read that one,
   also when another package owns it: no second key for one setting, and no check that two keys agree.
2. Otherwise pick the row that fits and read that page before writing code.
3. Follow the rules below.

| Need | Mechanism | Page in `docs/configuration/` |
| --- | --- | --- |
| Keys with types, bounds, defaults | JSON schema with `$configurationModule` | `recipes/01-validated-config-section.md` |
| Read a value | `@Config(path)` in the service that uses it; `cfg(path)` only where no class is possible, such as a decorator | `07-injecting-config-values.md` |
| Typed `get()` and `@Config` | `spinajs generate:config-types` | `README.md`, "Typed paths" |
| Files the package ships | `src/config/<name>.ts` | `03-config-files.md` |
| Secrets, values known later | `proto://` string, `ConfigVarProtocol` | `recipes/03-keep-secrets-out-of-files.md` |
| A Redis connection opened from a section | A subclass of `RedisConnection` of `@spinajs/redis` | `docs/redis/README.md` |
| Config names the implementation | `@AutoinjectNamedService`, `@AutoinjectService` | `08-config-selected-services.md` |
| Config lists implementations by name | `@AutoinjectNamedServices`; an `@OptionsSchema` on a class gives it its entry | `08-config-selected-services.md` |
| A setting that operators change at runtime | `@Config(path, { expose: true, exposeOptions })` with `@spinajs/configuration-db-source` | `docs/configuration-db-source/recipes/01-settings-operators-can-change.md` |
| Read and change those settings over HTTP | `@spinajs/configuration-http`, no controller of your own | `docs/configuration-http/recipes/01-let-admins-change-settings.md` |
| A file as a setting | `type: 'file'` and `ConfigFileUploads`; the upload route is yours | `docs/configuration-http/recipes/03-upload-a-file-setting.md` |
| Values from another service or table | `ConfigurationSource` | `04-custom-configuration-sources.md` |
| Values per region, tenant or other scope | Branches, `ConfigurationBranchResolver` | `11-configuration-branches.md` |
| The shared value inside a branch, for a result every unit of work gets | `@Config(path, { branches: false })`, `Configuration.withoutBranches(fn)` | `11-configuration-branches.md` |
| Change a value at runtime | `set()`, which checks the schema | `recipes/06-change-settings-at-runtime.md` |
| Manifest instead of a scan | `activeManifestOf(container)` | `12-manifest-settings.md` |
| Is this production | `isProduction()` | `docs/configuration-common/07-environment-names.md` |
| Values in a test | `onLoad()`; `this.Config = …` skips the schema | `recipes/07-test-with-in-memory-config.md` |

## Rules

- **`@Config(path)` sits in the service that uses the value.** No `readXConfig()` or `xSettings()` function, no settings
  object that only copies configuration.
- **The schema owns type, bounds and default.** Read the value as it is: no `defaultValue`, no `?? 3`, no `DEFAULT_*`
  constant, no range check in code. Code keeps only what a schema cannot say, such as "names a registered service": a
  method of the service that uses the value checks it, usually `resolve()`.
- **A new default goes into the schema, on each key.** A default on a whole object is lost when the app sets one of its
  keys. A shipped file holds only what the schema cannot: a joined list (`system.dirs.*`, permissions, providers), a
  value that depends on the environment, a value read without the schema.
- **A file in `src/config/` loads in every app that has the package installed**, imported or not. It imports nothing of the
  package that registers a service or a model.
- **A package that adds to a list whose default is in the schema replaces that default** (`audit.http.redact`): repeat
  it there.
- **Paths in a config file** come from `packageLibDirs('<name without scope>', '<dir>')` of `@spinajs/util`.
- **Register the schema once:** `registerConfigurationSchemaAtImport` at the top level of the schema's module, no
  `Bootstrapper`. Write it as a literal with `$id` and `$configurationModule`, or the manifest misses it.
- **Schema traps:** a nested object needs `default: {}` or its defaults are not filled. `additionalProperties: false`
  deletes unknown keys; `propertyNames` refuses them. `null` counts as set: an `integer` turns it into `0`.
- **A key a release removed** stays in the schema as `{ not: {}, description: 'Removed in 4.0: <what to set instead>.' }`:
  the boot fails with that text.
- **Arrays:** the app's array replaces yours, except at the paths in `COMPOSED_CONFIG_ARRAYS`.
- **Read in `resolve()` or later, not in a constructor or field initializer.** A `@Config` field has no initializer. A
  source or protocol uses the configuration it is given; resolving `Configuration` there never ends.
- **A subclass changes a `@Config` property by declaring it again with its own `@Config(path)`.** The property is a
  getter: assigning to it throws.
- **An exposed option names its `exposeOptions.type`**, or its row is not written. The database row wins over the config
  files. A default or `watch` changed in code later reaches only new rows: change the existing ones in a migration.
- **Read an exposed option at each use.** With `watch: true` the value changes while the app runs; a copy in a field keeps
  the old one. No `watch` on a row that holds a `proto://` reference: the poll does not load it.
- **A protocol whose look-up fails refuses the load** with `InvalidConfiguration`. A `proto://` string whose protocol
  is not registered stays as the value: the schema of a secret refuses it with
  `not: { pattern: '^[a-zA-Z0-9-]+://' }`. Never on a key that may hold a URL.
