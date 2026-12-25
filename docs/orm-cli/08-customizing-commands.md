# Customizing commands

Each command is a `CliCommand` subclass that `Cli` resolves from DI by its own class. You can swap a shipped command for a subclass, override the protected hooks it exposes, or write a new command on `resolveCliMigrator()` and the exported helpers.

## How it works

1. `@Command` on each class stores the command metadata and registers the class under `'__cli_command__'`.
2. `Cli` builds the commander command from the metadata of the class it discovered, for example `MigrateUpCommand`.
3. When the command is invoked, `Cli` calls `DI.resolve(MigrateUpCommand)`. A registration `DI.register(Sub).as(MigrateUpCommand)` makes DI return `Sub` instead.
4. Commander calls `execute(options)` on that instance. Name, description and options stay those of the shipped command.

The replacement must be registered before `Cli` dispatches, in your own CLI entry point; see [`@spinajs/cli`: run the CLI from your own entry point](../cli/07-cli-service.md#run-the-cli-from-your-own-entry-point).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `MigrateUpCommand` | Class token, singleton (no lifetime decorator); also `'__cli_command__'` | `MigrateUpCommand` | none shipped | `DI.register(Sub).as(MigrateUpCommand)`. Hooks: `execute(options)`, `requestedPlacements()`, `printPlan(migrator, options)`, `reportRun(migrator, executed, options)`, `explainEmptyNamedRun(migrator, name, connection?)`, `checkModelTables(orm, fake?)`, `migratePlacements(placements)`, `Log` |
| `MigrateDownCommand` | Class token, singleton; also `'__cli_command__'` | `MigrateDownCommand` | none shipped | `DI.register(Sub).as(MigrateDownCommand)`. Hooks: `execute(options)`, `announce(options)` (runs before `down()`; throw to veto), `Log` |
| `MigrateStatusCommand` | Class token, singleton; also `'__cli_command__'` | `MigrateStatusCommand` | none shipped | `DI.register(Sub).as(MigrateStatusCommand)`. Hooks: `execute(options)`, `collect(options)`, `printTable(entries, pendingInRunOrder)`, `toJson(entry)`, `iso(date)`, `state(entry)`, `explainFailed(failed)`, `explainInterrupted(interrupted)` |
| `MigrateSeedCommand` | Class token, singleton; also `'__cli_command__'` | `MigrateSeedCommand` | none shipped | `DI.register(Sub).as(MigrateSeedCommand)`. Hooks: `execute(options)`, `Log` |
| `MigrateResolveCommand` | Class token, singleton; also `'__cli_command__'` | `MigrateResolveCommand` | none shipped | `DI.register(Sub).as(MigrateResolveCommand)`. Hooks: `execute(options)`, `action(options)` (runs before the `Orm` is resolved), `Log` |
| `MigrateCreateCommand` | Class token, singleton; also `'__cli_command__'` | `MigrateCreateCommand` | none shipped | `DI.register(Sub).as(MigrateCreateCommand)`. Hooks: `execute(options)`, `Log`. The template is not overridable on the class |
| `MigrateDiffCommand` | Class token, singleton; also `'__cli_command__'` | `MigrateDiffCommand` | none shipped | `DI.register(Sub).as(MigrateDiffCommand)`. Hooks: `execute(name, options)`, `diff(connection, options, diagnostics)`, `write(prefix, connection, actionable, options)`. No `Log`: results go to stdout, diagnostics to stderr |
| Your own command | Your class token; discovered from your `system.dirs.cli` | none | none | Extend `CliCommand`, call `resolveCliMigrator()`, reuse the exported constants and functions |

`Log` is a `@Logger('ORM-CLI')` property on every command except `MigrateStatusCommand` and `MigrateDiffCommand`. Configure the `ORM-CLI` logger name in your log rules to route or silence command messages; the output of `migrate-status` and `migrate-diff`, the plan of `migrate-up --dry-run` and the `migrate-create` path go to stdout regardless.

### Hooks per command

| Command | Protected member | Called | Default behaviour |
| --- | --- | --- | --- |
| `MigrateUpCommand` | `requestedPlacements(): Promise<PlacementMigrations \| undefined>` | first, before `resolveCliMigrator()` | The registered `PlacementMigrations` when the unit of work asks for placements, else `undefined` |
| `MigrateUpCommand` | `printPlan(migrator: OrmMigrator, options: IMigrateUpCommandOptions): Promise<void>` | with `--dry-run`, instead of `migrator.migrate()` | Prints `migrator.plan()` on stdout and sets `process.exitCode = 1` when it has entries; see [Dry run](01-applying-migrations.md#dry-run) |
| `MigrateUpCommand` | `reportRun(migrator: OrmMigrator, executed: OrmMigration[], options: IMigrateUpCommandOptions): Promise<void>` | after every `migrator.migrate()` | Logs what was applied or recorded, or that nothing is pending; calls `explainEmptyNamedRun()` for an empty named run |
| `MigrateUpCommand` | `explainEmptyNamedRun(migrator: OrmMigrator, name: string, connection?: string): Promise<void>` | `--name` given and nothing applied | Looks the migration up in `migrator.Runner.status()`, logs why it did not run, sets `process.exitCode = 1` unless applied |
| `MigrateUpCommand` | `checkModelTables(orm: Orm, fake?: boolean): Promise<OrmException \| void>` | after `reportRun()`, only without `--name` and `--connection` | Returns when `orm.StrictTableCheck` is `false`; otherwise calls `orm.reloadTableInfo({ strict: true })`, logs a missing table at error level, sets `process.exitCode = 1` and resolves with the `OrmException`, which `execute()` returns as `tableCheckError`. An override must return it, or the caller of `execute()` gets no `tableCheckError` |
| `MigrateUpCommand` | `migratePlacements(placements: PlacementMigrations): Promise<IPlacementMigrationReport \| void>` | after `checkModelTables()`, only when the unit of work asks for placements ( tenant schemas, `--tenant` or `--all-tenants` of `@spinajs/tenancy/cli` ) | Calls `placements.run()`, logs the lines of `describePlacements(report)` (one per placement; a single line for an aborted run or one with no placement), all at error level when a placement failed or the run was aborted, sets `process.exitCode = 1` on a failure and resolves with the `IPlacementMigrationReport`, which `execute()` returns as `placements`. An override must return it, or the caller of `execute()` gets no `placements` |
| `MigrateDownCommand` | `announce(options: IMigrateDownCommandOptions): void` | after `resolveCliMigrator()`, before `migrator.Runner.down()` | Logs the scope about to be reversed |
| `MigrateStatusCommand` | `collect(options: IMigrateStatusCommandOptions): Promise<IMigrationStatusEntry[]>` | first | `migrator.Runner.status({ readOnly: true, connection })`; filter the report here |
| `MigrateStatusCommand` | `printTable(entries, pendingInRunOrder): void` | without `--json` | Prints the table, the summary, the pending list and the two explanations |
| `MigrateStatusCommand` | `toJson(e: IMigrationStatusEntry)` | per entry, with `--json` | The object under `entries`; add fields here |
| `MigrateStatusCommand` | `iso(d: Date \| string \| null): string \| null` | per printed time | ISO 8601, or the text the driver returned |
| `MigrateStatusCommand` | `state(e: IMigrationStatusEntry): string` | once per table line | `FAILED`, `applied`, `INTERRUPTED`, `rolled-back` or `pending` |
| `MigrateStatusCommand` | `explainFailed(failed: IMigrationStatusEntry[]): void` | at least one failed entry | Prints the blocking warning and two `migrate-resolve` invocations per entry |
| `MigrateStatusCommand` | `explainInterrupted(interrupted: IMigrationStatusEntry[]): void` | at least one interrupted entry | Prints the re-run warning, the start time and two `migrate-resolve` invocations per entry |
| `MigrateDiffCommand` | `diff(connection: string, options: IMigrateDiffCommandOptions, diagnostics: Diagnostic[]): Promise<{ driver: OrmDriver; changes: SchemaChange[] }>` | after the name checks | Reads the manifest and the live tables and compares them; pushes `MIG` diagnostics. Filter `changes` here to ignore a table |
| `MigrateDiffCommand` | `write(prefix: string, connection: string, actionable: ActionableChange[], options: IMigrateDiffCommandOptions): void` | changes found, without `--check` and `--sql` | Writes the file, prints its path on stdout and the `DESTRUCTIVE` steps on stderr |
| `MigrateResolveCommand` | `action(options: IMigrateResolveCommandOptions): MigrationResolveAction` | first, before `resolveCliMigrator()` | Maps the flags to `'applied'` or `'rolled-back'`; throws `InvalidArgument` on both or neither |

Complete samples for each hook are on the command's page: [`migrate-up`](01-applying-migrations.md#migrateupcommand-refuse-to-migrate-production-without-a-confirmation), [`migrate-down`](02-rolling-back-migrations.md#migratedowncommand-veto-a-full-rollback-in-production), [`migrate-status`](03-migration-status.md#migratestatuscommand-point-operators-at-your-runbook), [`migrate-resolve`](04-resolving-failed-migrations.md#migrateresolvecommand-keep-an-audit-trail-of-manual-resolutions), [`migrate-create`](05-scaffolding-migrations.md#migratecreatecommand-open-the-new-file-in-the-editor).

### Replace several commands from your own entry point

```ts sample
#!/usr/bin/env node
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Cli } from '@spinajs/cli';
import { IMigrationStatusEntry } from '@spinajs/orm';
import { IMigrateUpCommandOptions, IMigrateUpResult, MigrateStatusCommand, MigrateUpCommand } from '@spinajs/orm-cli';
import '@spinajs/log';

/** Prints `pending` rows in upper case so they stand out in a long report. */
class LoudMigrateStatusCommand extends MigrateStatusCommand {
  protected state(e: IMigrationStatusEntry): string {
    const state = super.state(e);
    return state === 'pending' ? 'PENDING' : state;
  }
}

/** Tags every migrate-up with the deploy id from CI. */
class TaggedMigrateUpCommand extends MigrateUpCommand {
  public async execute(options: IMigrateUpCommandOptions): Promise<IMigrateUpResult | void> {
    this.Log.info(`deploy ${process.env.DEPLOY_ID ?? 'local'}: migrate-up starting`);
    return super.execute(options);
  }
}

async function acme(): Promise<void> {
  DI.register(LoudMigrateStatusCommand).as(MigrateStatusCommand);
  DI.register(TaggedMigrateUpCommand).as(MigrateUpCommand);

  for (const b of DI.resolve(Array.ofType(Bootstrapper))) {
    await b.bootstrap();
  }
  await DI.resolve(Configuration);
  await DI.resolve(Cli);
  process.exit(process.exitCode ?? 0);
}

void acme();
```

This entry point needs no argv provider for `--env` or `--app`: `Cli` hides the framework options from commander by itself. Register one as in [`@spinajs/cli`: argv provider](../cli/06-argv-provider.md) to hide extra options of your own.

### Write a new command on the CLI migrator

A command of your own gets the same tool-mode migrator, booted without the application's boot check, through `resolveCliMigrator()`. This one prints the status as JSON for a dashboard and keeps the deploy-gate exit code.

```ts sample
import { CliCommand, Command, Option } from '@spinajs/cli';
import { resolveCliMigrator } from '@spinajs/orm-cli';

// spinajs migrate-status:json --connection reporting
@Command('migrate-status:json', 'Prints migration status as JSON, one object per migration')
@Option('-c, --connection [connection]', false, 'only this connection')
export class MigrateStatusJsonCommand extends CliCommand {
  public async execute(options: { connection?: string }): Promise<void> {
    const migrator = await resolveCliMigrator();
    const entries = (await migrator.Runner.status()).filter((e) => !options.connection || e.connection === options.connection);

    console.log(JSON.stringify(entries.map((e) => ({ name: e.name, connection: e.connection, applied: e.applied, failed: e.failed, interrupted: e.interrupted, pending: e.pending, batch: e.batch, checksumMismatch: e.checksumMismatch })), null, 2));

    if (entries.some((e) => e.failed || e.pending)) {
      process.exitCode = 1;
    }
  }
}
```

Put it in its own file in a directory your application lists in `system.dirs.cli`.

`describePlacements(report)` is exported: it turns an `IPlacementMigrationReport` into `{ failed, lines }`, the lines `migrate-up` logs. Use it in a deploy command of your own that runs `PlacementMigrations` itself.

## Important behaviour

- **Keep a replacement subclass out of `system.dirs.cli`.** It inherits the shipped `@Command` metadata, so discovery would add a second command with the same name, and commander runs the first one registered.
- **Do not add `@Option` to a subclass of a shipped command.** `@Option` appends to the inherited metadata array, so the new option leaks into the shipped command too. Declare a new command on `CliCommand` instead.
- **Register before `Cli` dispatches.** Commands resolve lazily; a registration made after the command was resolved is ignored for that run.
- **`migrationTemplate()` and `resolveCliMigrator()` are imported directly by the commands.** Replacing them on a subclass or in DI changes nothing; override `execute()` or write a new command.
- **A command of your own gets no table check.** The CLI migrator boots without the boot check and the `Orm` only warns about a missing table; call `orm.reloadTableInfo({ strict: true })` after `migrator.migrate()` when the command must fail like `migrate-up` does.
- **A command that injects the `Orm` is not in tool mode.** Injecting or resolving the `Orm` before `resolveCliMigrator()` boots it as an application does, with the boot check, so the command refuses a database with pending migrations.
- **Commands are singletons.** State kept on a command instance survives between calls in the same process, which matters when a script calls `execute()` twice.

## Best practices

- Call `super` in an overridden hook unless you mean to drop the shipped wording; the shipped messages carry the recovery commands operators rely on.
- Report "not current" with `process.exitCode = 1` and errors by throwing, like the shipped commands; the bin maps them to `1` and `-1`.
- Write machine-readable output with `console.log` and diagnostics through `this.Log`.

## Patterns and antipatterns

```ts
// Don't: a subclass with its own @Option in a scanned directory; it duplicates `migrate-up`
// and adds `--ticket` to the shipped command as well
@Option('--ticket <id>', true)
export class TicketMigrateUpCommand extends MigrateUpCommand {}

// Do: a new command, with its own name and options, that reuses the CLI migrator
@Command('migrate-up:ticket', 'Applies pending migrations for a change ticket')
@Option('--ticket <id>', true)
export class TicketMigrateUpCommand extends CliCommand {
  public async execute(options: { ticket: string }): Promise<void> {
    const migrator = await resolveCliMigrator();
    await migrator.migrate();
  }
}
```

## Related

- [`@spinajs/cli`: commands](../cli/02-commands.md#services-and-extension-points): `CliCommand`, its lifecycle hooks, and the general replacement rules.
- [The CLI migrator](06-cli-orm.md): what `resolveCliMigrator()` returns and how to replace the `Orm`.
- [Command discovery](07-command-discovery.md): where command files must live.
