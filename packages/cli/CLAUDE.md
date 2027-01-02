# @spinajs/cli

For editing this package. Behaviour: [docs/cli/README.md](../../docs/cli/README.md), one page per topic;
[05-command-discovery.md](../../docs/cli/05-command-discovery.md) before you touch how commands are found.

26 packages ship commands on top of this one, and `tenancy` ships a hook around every command.

## Test

From `packages/cli`, one file:
`npx ts-mocha --config ../di/.mocharc.json -p tsconfig.json test/<file>.test.ts --bail`

- Without that `--config` a file argument runs the whole suite: `.mocharc.json` holds a `spec` glob that mocha merges
  in.
- `cli-entry.test.ts` and `build-effective-dirs.test.ts` start the built `lib/cli.js`. Rebuild this package first, or
  they test the old code.
- `build-effective-dirs.test.ts` and the `generate-*` tests read fixtures of `packages/compiler/test/fixtures`.

## Invariants

- **Every file in `src/cli/` is imported on every `spinajs` run**, whatever the command. An optional package
  (`compiler`, `openapi`, `asyncapi`, `client`, `codemods`, `authz-ir`, `authz-verify`) is loaded with `import()` inside
  `execute()`, through `optionalPeer()`, which says "install" when that package itself is missing. At the top of the file only `import type`.
- **A file in `src/cli/` exports command classes only.** `Cli.Commands` skips an export without
  `@Command`, but an undecorated `CliCommand` base class there logs a warning on every run. Helpers live in `src/`, like
  `verify-module.ts`.
- **Commands are found by the scan of `system.dirs.cli` or in the manifest.** `@Command` registers nothing in DI.
- **Commands are listed without being created.** An instance is resolved only for the command that runs and its
  parents. A service that must start before it goes in the `dependencies` of `@Command`.
- **A failed command throws.** The bin prints the message, logs the whole error and exits with -1 (255 on POSIX).
  `process.exitCode = 1` is for a result of its own, such as "found something". The bin exits as soon as `execute()` settles, so work
  that is not awaited is cut off.
- **Text for a person goes through `@Logger`, never `console`.**
- **Results for a machine go through `process.stdout.write`**, never the logger. The framework log can share stdout, so
  a command with such output also takes an option for an output file.
- **`src/index.ts` must not import `imports.ts` or `args.ts`.** Only the bin loads them: they register the
  `system.cli` schema and the bin's argument provider, which an app that imports this package must not get.
- **`src/cli.ts` imports nothing but the compile cache** before it loads `run-cli.js`; a static import there runs
  uncached.

## Where a change reaches further

- **The compiler reads `CliCommand`, `Command`, `Option` and `Argument` by name**
  (`packages/compiler/src/extractors/commands.ts`). A new way to declare a command needs that file too, or the command
  is missing when an app runs from its manifest.
- **`--app`, `--env`, `--apppath` and `--config-path` belong to `@spinajs/configuration`.** The bin strips them before
  commander parses. Add another one to `SPINAJS_ARGV_OPTIONS` (`src/argv.ts`), or commander rejects it.
- **An option for all commands is a `CliCommandHook`** (`src/hooks.ts`). `@spinajs/tenancy` adds its tenant options
  this way; do not hard-code one here.
- **No import of `@spinajs/log` in `src/`:** it is a devDependency for the tests, because log depends on fs, and fs on
  this package. Use `@spinajs/log-common` and `resolveCliLog()`. `authz-ir` and `authz-verify` depend on this
  package as well, so not even their types are imported: see `AuthzIrModule` in `src/authz-ir.ts`.
- **`Build` passes booted configuration to the compiler as data.** The compiler evaluates none. A configuration value
  that analysis needs is read in `src/cli/Build.ts` and becomes an option of `buildAppManifest`.
- **A new command or option** also goes in [08-command-reference.md](../../docs/cli/08-command-reference.md).
