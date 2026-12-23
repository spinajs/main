# @spinajs/orm-cli

For editing this package. Behaviour and API: [docs/orm-cli/README.md](../../docs/orm-cli/README.md).

The commands wrap `OrmMigrator` of `packages/orm`: ordering, locking and the tracking table are changed there. Deploy
scripts depend on the exit codes and on stdout.

## Test

From `packages/orm-cli`, no server needed:
`npx mocha --config ../orm-sqlite/.mocharc.json --timeout 30000 test/<file>.test.ts --grep "<name>" --bail`. The own
`.mocharc.json` adds the whole suite. Commands under test run on `lib/` of `orm` and `orm-sqlite`.

## Invariants

- **Never `DI.resolve(Orm)` before `resolveCliMigrator()`.** The boot check refuses the pending or failed state the
  command is there to handle. `migrate-create` resolves neither: it works without a database.
- **"Not current" is `process.exitCode = 1`, an error is a throw** (the bin exits with -1). Never `process.exit()`:
  commands also run in-process.
- **stdout is the result, everything else is log or stderr.** Scripts read the `migrate-create` and `migrate-diff` path,
  the `--sql` DDL, `migrate-status` and its `--json` document.
- **`migrate-status` and `--dry-run` never write**: `status({ readOnly: true })` creates no tracking table.
- **Files are written with the `wx` flag.** Two runs in one second give the same class name.
- **Names that go into generated source are checked first** against the regular expressions in `migration-scaffold.ts`.
- **`execute()`, `checkModelTables()` and `migratePlacements()` of `migrate-up` return their result** to in-process
  callers; an override or a new early `return` keeps that.

## Where a change reaches further

- **A command** is found because its file is in `src/cli/`, not because of the export in `src/index.ts`. Add it to
  `docs/orm-cli/07-command-discovery.md`, `08-customizing-commands.md` and `docs/cli/09-commands-of-other-packages.md`.
- **Renaming a protected method** breaks applications that replace a command by subclass; the hooks are listed in
  `docs/orm-cli/08-customizing-commands.md`.
- **The generated migration and the `MIG` codes come from `packages/orm/src/schema-diff/`.**
