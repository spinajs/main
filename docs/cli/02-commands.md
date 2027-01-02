# Commands

A command is a class that extends `CliCommand`, carries `@Command` and implements `execute()`. The `Cli` service turns its metadata into a commander command and resolves the class from DI only when the command is invoked.

## How it works

1. **Declaration.** `@Command` stores an `ICommand` under the `cli:command` metadata key (`META_COMMAND`) on the class.
2. **Discovery.** `Cli.resolve()` lists the file through `system.dirs.cli` ([Command discovery](05-command-discovery.md)). A listed `CliCommand` subclass without `@Command` is skipped with the warning `Command ... is not marked as command`; any other export without it is skipped silently.
3. **Build.** `Cli.resolve()` creates a commander `Command` named after the first token of `nameAndArgs`, declares the rest of `nameAndArgs` as its arguments, applies the `ICommand` fields, adds the options and arguments ([Arguments and options](03-arguments-and-options.md)), and registers `preAction`, `postAction` and action handlers.
4. **Tree.** Commands with `parent` are attached to the command whose name matches; the rest go to the top level. `opts` is passed to `addCommand`.
5. **Dispatch.** When commander selects the command, its parent's `preSubcommand` hook resolves the command's `dependencies`, then calls `DI.resolve(<command class>)` once and calls `onCreation(command)`. The resolved instance is memoized for the run.
6. **Execute.** Commander runs the `preAction` hooks, then `execute(...args, options, command)`, then the `postAction` hooks ([Lifecycle hooks](04-lifecycle-hooks.md)).
7. **Errors.** A failing `DI.resolve()` logs `Cannot resolve command ${command} ( ${file} )` and rejects the run. An error thrown by `execute()` rejects `Cli.resolve()`.

### Arguments of `execute()`

Commander calls `execute` with:

1. One value per `@Argument`, in declaration order (top to bottom). A variadic argument arrives as `string[]`.
2. The options object, keyed by the camel-cased long flag name (`--dry-run` becomes `dryRun`).
3. The commander `Command` object (`CommanderCommand`) that ran.

```ts
@Command('user:rename', 'Renames a user')
@Argument('login', true)
@Argument('newLogin', true)
@Option('-n, --notify', false, 'email the user')
export class RenameUserCommand extends CliCommand {
  public async execute(login: string, newLogin: string, options: { notify?: boolean }, command: CommanderCommand) {}
}
```

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Command(nameAndArgs, description, opts?)` | class | `nameAndArgs`: command name with optional arguments; `description`; `opts`: commander `CommandOptions` | Marks the class as a command |
| `@Command(config: ICommand)` | class | every field of `ICommand`, below | Same, with the full option set |
| `@SystemTask(reason)` | class | `reason`: why the command runs without a user | Records the reason; see [Commands that run as `SYSTEM`](#commands-that-run-as-system) |

`@Command` is independent of the order of `@Argument` and `@Option` on the same class.

### `ICommand` fields

| Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `nameAndArgs` | `string` | required | The command name, optionally followed by commander argument syntax (`'greet <name> [greeting]'`). The first space-separated token is the name `parent` matches against |
| `description` | `string` | `''` in the positional form | Help description, translated |
| `opts` | `CommandOptions` | `undefined` | Passed to commander's `addCommand`: `hidden` leaves the command out of the help list, `isDefault` runs it when its parent is invoked without a subcommand (a bare `spinajs` still prints help) |
| `aliases` | `string[]` | none | Alternative names, eg. `['ls']` |
| `summary` | `string` | none | Short text in the parent's command list, translated |
| `usage` | `string` | generated | Usage line in help |
| `parent` | `string` | none | Name of the parent command; the command is nested under it |
| `allowUnknownOption` | `boolean` | `false` | Accept options not declared on the command |
| `allowExcessArguments` | `boolean` | commander default (`true` in v10) | Accept more operands than declared |
| `passThroughOptions` | `boolean` | `false` | Options after the first operand are passed on as operands |
| `enablePositionalOptions` | `boolean` | `false` | Options are parsed per command level, so a subcommand can reuse a parent's option name |
| `helpText` | `Array<{ position: AddHelpTextPosition; text: string }>` | none | Extra help sections (`'beforeAll'`, `'before'`, `'after'`, `'afterAll'`), translated |
| `configureHelp` | `HelpConfiguration` | none | Commander help formatting, eg. `{ sortOptions: true }` |
| `dependencies` | `Array<Class<unknown> \| Token<unknown>>` | none | Services resolved before the command; see below. Object form only |

### Services a command needs started

`dependencies` lists services the command needs started but never reads, such as `Orm` for a command that only uses models:

```ts
@Command({ nameAndArgs: 'report:tenants', description: 'Prints every tenant', dependencies: [Orm] })
export class ReportTenants extends CliCommand {
  @Logger('reports')
  protected Log: Log;

  public async execute(): Promise<void> {
    for (const row of await TenantModel.all()) this.Log.info({ tenant: row.id }, 'tenant ${tenant}');
  }
}
```

The services are resolved in the listed order, only when the command runs, before the command is created; a failure stops the run before the command.

### Commands that run as `SYSTEM`

No user is signed in when a command runs, so every authorization check in it denies access. A command whose work belongs to nobody wraps that work in `authz().runAs(SYSTEM, '<reason>', fn)` and carries `@SystemTask('<reason>')`, so a reviewer sees which commands run unchecked:

```ts
@SystemTask('removes expired sessions of every tenant')
@Command('sessions:purge', 'Deletes expired sessions')
export class PurgeSessionsCommand extends CliCommand { /* ... */ }
```

`@SystemTask` grants nothing: it only records the reason, which `spinajs build` writes into the manifest and `spinajs doctor` asks for ([AUTHZ009](../compiler/diagnostics/AUTHZ009.md)). `@spinajs/cli` re-exports it and `systemTaskOf(target)`, which reads the reason, from `@spinajs/util`. See [System tasks](../util/18-system-tasks.md) and [Run code without a user](../authz/recipes/03-run-code-without-a-user.md).

### What a command prints

| Output | Write it with |
| --- | --- |
| A result or a message for a person | The command's `@Logger` property |
| Data for a program, such as the JSON of a `--json` option | The file of an `--out` option, or `process.stdout.write()` |
| A secret that is shown once, or a QR code | `process.stdout.write()`: a log target may store the line |

- Do not use `console`. Its output misses the log targets, and a log rule cannot turn it off.
- Put values into the fields of the call, not into the message: `this.Log.info({ tenant }, 'tenant ${tenant}')`. See [Logging API](../log/01-logging-api.md).
- The logger is silent while no `Log` is registered, so the command prints nothing. Importing `@spinajs/log` registers one. A package that ships commands imports `Log` and `Logger` from `@spinajs/log-common`, and the app loads `@spinajs/log`.

## Subcommands

Give the child `parent: '<parent name>'`. Nesting is unlimited, and the file order does not matter: `Cli` builds every command first and assembles the tree afterwards.

```ts
@Command({ nameAndArgs: 'cache', description: 'Cache maintenance' })
export class CacheCommand extends CliCommand {
  @Logger('cache')
  protected Log: Log;

  public async execute(): Promise<void> {
    this.Log.info('Use: spinajs cache clear | spinajs cache warm');
  }
}

@Command({ nameAndArgs: 'clear', description: 'Clears the cache', parent: 'cache' })
export class CacheClearCommand extends CliCommand { /* spinajs cache clear */ }
```

- A parent is a normal command: it needs `execute()` (abstract on `CliCommand`), and `execute()` runs when the parent is invoked without a subcommand.
- A `parent` that matches no command logs `Parent command ... not found; registering at top level` and the child is registered at the top level.
- `parent` matches the parent's name, never its aliases.
- Every command has an action, and commander 10 allows excess operands by default. `spinajs db vacum` (a typo) therefore runs `db`'s `execute()` with `'vacum'` as an extra operand instead of failing. Set `allowExcessArguments: false` on the parent to turn the typo into an error.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `CliCommand` | Abstract base; each subclass is resolved by its own class with `DI.resolve(type)`, lazily, at most once per run. Lifetime is the class's own: singleton unless the class has `@NewInstance()` or another lifetime decorator | none; every command is user code | [This package's commands](08-command-reference.md) and [those of other packages](09-commands-of-other-packages.md) | Subclass `CliCommand` and add `@Command`; share code through an abstract undecorated base; swap a shipped command's instance with `DI.register(Sub).as(ShippedCommand)` |

### `CliCommand`: what you implement

| Member | Kind | Called by | Default |
| --- | --- | --- | --- |
| `execute(...args)` | abstract, async; returns `Promise<unknown>`, so a command may resolve with a result for in-process callers. The bin ignores it | the commander action | none; required |
| `onCreation(command)` | hook | parent's `preSubcommand`, before parsing | no-op |
| `onPreAction(thisCommand, actionCommand)` | hook | commander `preAction` | no-op |
| `onPostAction(thisCommand, actionCommand)` | hook | commander `postAction` | no-op |
| `resolve()` | `AsyncService` lifecycle | `DI.resolve()`, before `onCreation` | no-op |

`CliCommand` extends `AsyncService`, so `@Autoinject`, `@Logger`, `@Inject` and an async `resolve()` work like in any service.

### `CliCommand`: a shared base class for a command family

Put shared setup in an abstract base without `@Command`, and decorate only the concrete commands. `@spinajs/authz-orm`'s `AuthzOrmCliCommand` follows this pattern.

```ts sample
import { Log, Logger } from '@spinajs/log';
import { Autoinject } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Argument, CliCommand, Command, Option } from '@spinajs/cli';

/** Shared setup for every `tenant:*` command. Not decorated, so it is never a command itself. */
export abstract class TenantCommand extends CliCommand {
  @Logger('tenants')
  protected Log: Log;

  @Autoinject()
  protected Config: Configuration;

  protected tenants(): string[] {
    return this.Config.get<string[]>('app.tenants', []);
  }

  protected requireTenant(name: string): void {
    if (!this.tenants().includes(name)) {
      this.Log.error({ tenant: name, known: this.tenants() }, 'Unknown tenant ${tenant}. Known: ${known}');
      process.exitCode = 1;
    }
  }
}

@Command('tenant:list', 'Lists configured tenants')
export class TenantListCommand extends TenantCommand {
  public async execute(): Promise<void> {
    this.tenants().forEach((tenant) => this.Log.info({ tenant }, 'tenant ${tenant}'));
  }
}

@Command({ nameAndArgs: 'tenant:suspend', description: 'Suspends a tenant', aliases: ['tenant:off'] })
@Argument('tenant', true, 'tenant name')
@Option('-r, --reason <text>', true, 'reason stored in the audit log')
export class TenantSuspendCommand extends TenantCommand {
  public async execute(tenant: string, options: { reason: string }): Promise<void> {
    this.requireTenant(tenant);
    if (process.exitCode) return;
    this.Log.info(`Suspending ${tenant}: ${options.reason}`);
  }
}
```

Discovery finds every exported command of a file ([Command discovery](05-command-discovery.md#important-behaviour)), so the two commands can share one file. Keep `TenantCommand` outside the scanned directory: an undecorated `CliCommand` subclass there is skipped with the `not marked as command` warning.

### `CliCommand`: replace a shipped command's behaviour

`Cli` builds the commander command from the discovered class's metadata, but gets the instance with `DI.resolve(<discovered class>)`. A registration `.as(<discovered class>)` therefore swaps the code that runs while the name, arguments and options stay the same.

Register the replacement before `Cli.resolve()` dispatches: in a module the `spinajs` bin imports first ([`system.cli.imports`](01-running-the-cli.md#configuration)), or in your own entry point ([`Cli` service](07-cli-service.md#run-the-cli-from-your-own-entry-point)). Keep the subclass out of every `system.dirs.cli` directory: it inherits the `@Command` metadata, so discovery would add it as a second command with the same name.

```ts sample
import { DI } from '@spinajs/di';
import { MigrateUpCommand, IMigrateUpCommandOptions, IMigrateUpResult } from '@spinajs/orm-cli';

/** Runs the shipped `migrate-up` and appends an audit line. */
export class AuditedMigrateUpCommand extends MigrateUpCommand {
  public async execute(options: IMigrateUpCommandOptions): Promise<IMigrateUpResult | void> {
    const startedAt = new Date().toISOString();
    const result = await super.execute(options);
    this.Log.info({ startedAt, user: process.env.USER ?? 'unknown', fake: options.fake === true }, 'migrate-up started ${startedAt} by ${user}, fake=${fake}');
    return result;
  }
}

// Runs when the module is imported: list its built file in `system.cli.imports`.
DI.register(AuditedMigrateUpCommand).as(MigrateUpCommand);
```

## Important behaviour

- Arguments in `nameAndArgs` are declared before the `@Argument` ones and have no description. Use `@Argument` when the help should describe them.
- Commands are resolved lazily. Unrelated commands are never instantiated, so a command whose `resolve()` throws breaks only its own invocation.
- The parents on the dispatch path are resolved too: `spinajs db migrate` resolves `db` (its `onCreation` and hooks run) before `migrate`.
- A subclass of a decorated command inherits its options and arguments. `@Option` or `@Argument` on the subclass adds to a copy, so the parent command does not get them.
- `META_COMMAND` (`'cli:command'`) is the metadata key of the `ICommand`; a tool that lists commands reads it with `Reflect.getMetadata(META_COMMAND, type)`.
- Two commands with the same name are both added; commander dispatches to the first one registered.
- Command descriptions, summaries and help texts go through the [translator](07-cli-service.md#translation) once, when the tree is built.

## Best practices

- Name commands `<area>:<verb>` (`configuration:dump`, `tenant:suspend`), or group them under a parent command when there are more than a few in one area.
- Keep constructors and property initializers free of side effects; do I/O in `execute()` or `resolve()`.
- Write the file of an `--out` option with `writeOutput(path, text)` from `@spinajs/cli`: it creates the missing folders and returns the absolute path.
- Print through the command's `@Logger`, never with `console`; see [What a command prints](#what-a-command-prints). Log rules and targets decide which lines reach the terminal.

## Patterns and antipatterns

```ts
// Don't: an argument in the name has no description in the help and no `choices`, so `spinajs report dayly` runs
@Command('report <period>', 'Prints a report')
export class ReportCommand extends CliCommand {}

// Do
@Command('report', 'Prints a report')
@Argument({ name: 'period', required: true, choices: ['daily', 'weekly'] })
export class ReportCommand extends CliCommand {}
```

```ts
// Don't: the subclass inherits every argument and option of `report`, so `report:csv` asks for them too
@Command('report:csv', 'Prints a CSV report')
@Option('--format <f>', false)
export class CsvReportCommand extends ReportCommand {}

// Do: share an undecorated abstract base
export abstract class ReportBase extends CliCommand {}
@Command('report', 'Prints a report') export class ReportCommand extends ReportBase {}
@Command('report:csv', 'Prints a CSV report') @Option('--format <f>', false) export class CsvReportCommand extends ReportBase {}
```

## Examples

### Group database commands under one parent

```ts sample
import { Log, Logger } from '@spinajs/log';
import { CliCommand, Command, Option } from '@spinajs/cli';

// spinajs db              -> prints the hint
// spinajs db vacuum -f    -> runs DbVacuumCommand
@Command({
  nameAndArgs: 'db',
  description: 'Database maintenance',
  helpText: [{ position: 'after', text: '\nExamples:\n  $ spinajs db vacuum --full' }],
})
export class DbCommand extends CliCommand {
  @Logger('db')
  protected Log: Log;

  public async execute(): Promise<void> {
    this.Log.info('Run `spinajs db --help` to list database commands.');
  }
}

// In its own file in the same commands directory.
@Command({ nameAndArgs: 'vacuum', description: 'Reclaims free pages', parent: 'db', aliases: ['compact'] })
@Option('-f, --full', false, 'rebuild the whole file')
export class DbVacuumCommand extends CliCommand {
  @Logger('db')
  protected Log: Log;

  public async execute(options: { full?: boolean }): Promise<void> {
    this.Log.info(options.full ? 'VACUUM FULL' : 'VACUUM');
  }
}
```

## Built-in commands

See the [command reference](08-command-reference.md) for the commands of this package and [Commands of other packages](09-commands-of-other-packages.md) for the rest.

## Related

- [Arguments and options](03-arguments-and-options.md): `@Argument` and `@Option`.
- [Lifecycle hooks and commander access](04-lifecycle-hooks.md): `onCreation`, `onPreAction`, `onPostAction`.
- [Command discovery](05-command-discovery.md): where command files come from.
