# @spinajs/configuration

For editing this package. Behaviour and API: [docs/configuration/README.md](../../docs/configuration/README.md), one
page per feature. Read the page of the feature you change first, and for load order also "How it works" in
`01-configuration-service.md`.

107 packages depend on this one, `log`, `validation` and `orm` among them. A changed merge order, default or schema
rule changes how every application boots.

## Test

From `packages/configuration`, one file or one test:
`npx ts-mocha -p tsconfig.json --no-config -n loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- Without `--no-config`, the `spec` glob of `.mocharc.json` runs the whole suite whatever file you name.
- Give each test a child container with `configurationOf(values)` and `NoSource` from `test/fixtures.ts`. A test that
  keeps the file sources loads the config of every installed package and takes seconds.
- Do not call `DI.clearRegistry()`: the file sources register once, at import, and stay gone for the rest of the run.
- `boot-module-graph.test.ts` runs the built `lib/`: build this package first.

## Invariants

- **Copying a section loads its lazy values.** `load()` wraps objects that hold a `ConfigVar` in a proxy, so a spread,
  `cloneDeep` or `JSON.stringify` fetches every secret and path in it. Copy with `copyForCheck`, inspect through
  `unwrapLazy`.
- **A refused change changes nothing.** Ajv coerces and fills defaults in place, so a value is checked on a copy first
  (`checkChange`, `refusalOf`) and validated in place only when it passed. `load()` puts the previous tree back.
- **`Origins` follows `Config`.** Code that writes into the tree records the same write in `ConfigOrigins` (`mergeLayer`,
  `set`, `merge`), or `originOf()` answers the layer before it. Defaults are not recorded.
- **Packages stay below the app in every format.** File sources return the `packages` and `app` layers from
  `LoadLayers()`; the boot never calls their `Load()`. A new step for file sources goes into `loadFileLayers()`.
- **Discovery has two paths with one result.** Without a manifest `BaseFileSource` lists the package dirs; with one,
  `manifestPackageConfigFiles` does. Change the order or the patterns in both; `manifest-source.test.ts` compares
  them.
- **`glob` and `minimatch` load on demand** through `lazyGlob` and `lazyMinimatch`. A static import puts them into
  every boot.
- **Readers find the Configuration through `getOwnConfiguration`**, not `Container.get`, which matches by name and can
  answer with the instance of an ancestor.
- **`src/config/configuration.ts` holds no environment flag.** It is imported before `--env` is known and also loads
  as a package config file, so a flag there overrides the one `load()` derived.
- **The browser entry shares files with the Node entry**, `decorators.ts` and `util-common.ts` among them. They must
  not import `configuration.ts`, `sources.ts`, `util.ts` or Ajv; a type-only import is fine.

## Where a change reaches further

- **The compiler reads this API by name:** the registrars of schemas in `SCHEMA_REGISTRARS`
  (`packages/compiler/src/extractors/values.ts`), the decorators that take a config path in `PATH_DECORATORS`
  (`extractors/config.ts`). A new one must be added there, or the manifest and `spinajs doctor` miss it.
- **An array that packages and the app fill together** needs its path in `COMPOSED_CONFIG_ARRAYS` and in the table of
  `docs/configuration/01-configuration-service.md`. Otherwise the app's array replaces the packages' entries.
- **Subclasses in other packages and apps** override `loadSources`, `onLoad`, `initValidator` and `configure`, and
  assign `Config` and `Sources`. Treat these protected members as public API.
- **`BrowserFrameworkConfiguration` has its own `load()`.** Repeat a change of the merge order there.
- **Logging:** `@spinajs/log` depends on this package, so use `InternalLogger`.
