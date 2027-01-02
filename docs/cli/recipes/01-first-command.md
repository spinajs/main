# Write your first command

Add a maintenance task to your app as a `spinajs` command. You write one class; the bin finds it, parses its arguments and options, builds it from DI and runs it with your configuration and services.

## When to use

- A task runs from a terminal, an npm script, a cron job or a CI step: seed data, purge old rows, re-send emails, rebuild a cache.
- The task needs the same services and configuration as the running app.

## What you need

- Packages: `@spinajs/cli`, `@spinajs/di`, `@spinajs/configuration`, `@spinajs/log`
- A folder for command files, listed in `system.dirs.cli` ([Command discovery](../05-command-discovery.md))

## Steps

1. Tell the CLI where your commands are. Add a config file to your app; it compiles to `lib/config/cli.js`, which `@spinajs/configuration` loads. `system.dirs.*` arrays concatenate, so the directories of installed packages stay in the list.

```ts sample
import { join, resolve } from 'path';

// src/config/cli.ts
const config = {
  system: {
    dirs: {
      cli: [resolve(join(process.cwd(), 'lib', 'cli'))],
    },
  },
};

export default config;
```

2. Write the command in that folder (`src/cli/InviteUsers.ts`, compiled to `lib/cli/InviteUsers.js`). Extend `CliCommand`, describe the command line with `@Command`, `@Argument` and `@Option`, and put the work in `execute()`. Inject services like in any other class.

```ts sample
import { Log, Logger } from '@spinajs/log';
import { Autoinject } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Argument, CliCommand, Command, Option } from '@spinajs/cli';

interface InviteOptions {
  role: string;
  dryRun?: boolean;
}

/** Your own service; the command gets the same singleton the app uses. */
export class Invitations {
  public async send(email: string, role: string): Promise<boolean> {
    return email.includes('@') && role.length > 0;
  }
}

@Command('users:invite', 'Sends invitations to new users')
@Argument({ name: 'emails', required: true, variadic: true, description: 'addresses to invite' })
@Option({ flags: '-r, --role <role>', description: 'role of the new users', choices: ['viewer', 'editor', 'admin'], defaultValue: 'viewer' })
@Option('-d, --dry-run', false, 'only print what would be sent')
export class InviteUsersCommand extends CliCommand {
  @Logger('users')
  protected Log: Log;

  @Autoinject()
  protected Config: Configuration;

  @Autoinject()
  protected Invitations: Invitations;

  public async execute(emails: string[], options: InviteOptions): Promise<void> {
    const sender = this.Config.get<string>('mail.from', 'noreply@example.com');
    let failed = 0;

    for (const email of emails) {
      if (options.dryRun) {
        this.Log.info({ email, role: options.role, sender }, 'would invite ${email} as ${role} from ${sender}');
        continue;
      }
      if (!(await this.Invitations.send(email, options.role))) {
        this.Log.error({ email }, 'FAILED ${email}');
        failed++;
      }
    }

    this.Log.info(`Invited ${emails.length - failed} of ${emails.length} users as ${options.role}`);
    if (failed > 0) {
      process.exitCode = 1;
    }
  }
}
```

3. Build the app and run the command from its folder. `--app` and `--env` pick the configuration; commands never see them.

```bash
npm run build
npx spinajs users:invite --help
npx spinajs users:invite ann@example.com bob@example.com --role editor --dry-run
npx spinajs users:invite ann@example.com --env production
```

## How it works

1. The bin runs the bootstrappers, loads the configuration, then resolves the `Cli` service ([Running the CLI](../01-running-the-cli.md)).
2. `Cli` imports every `.ts` and `.js` file below the `system.dirs.cli` folders and turns each exported class with `@Command` into a commander command ([Command discovery](../05-command-discovery.md)).
3. When commander selects the command, `Cli` resolves it from DI, so its `@Autoinject` and `@Logger` properties are set and its async `resolve()` has run. Only the invoked command and its parents are resolved; other commands are never instantiated ([Commands](../02-commands.md#how-it-works)).
4. Commander parses the rest of the command line. A value outside `choices`, a missing required argument or an unknown option stops the run before `execute()`.
5. `execute()` receives one value per `@Argument` in declaration order (a variadic one as `string[]`), then the options object keyed by the camel-cased long flag (`--dry-run` is `dryRun`), then the commander `Command`.
6. When `execute()` settles, the bin exits with `process.exitCode`, or `0` when it is unset.

## Variations

- **Arguments in the name.** `@Command('users:remove <login>', 'Removes a user')` declares the argument inline. It has no help description; use `@Argument` when the help should describe it.
- **Aliases and help text.** The object form `@Command({ nameAndArgs, description, aliases: ['invite'], helpText: [{ position: 'after', text: '...' }] })` sets every field listed in [`ICommand` fields](../02-commands.md#icommand-fields).
- **Async setup.** `CliCommand` extends `AsyncService`; override `resolve()` to open a connection before `execute()` runs.
- **Check what a command reads.** `spinajs configuration:dump -p mail.from --env production` prints the value the command will see.

## Pitfalls

- **The command does not show up.** Its folder is not in `system.dirs.cli`, the file exports no class, or the class lacks `@Command`. Run `spinajs configuration:dump -p system.dirs.cli` and look for `Found command ...` and `not marked as command` in the log.
- **Pointing `system.dirs.cli` at `src/cli` in production.** The bin imports the files as they are; use the compiled `lib/cli` unless the process runs through a TypeScript loader.
- **Unawaited work.** The bin calls `process.exit()` as soon as `execute()` settles; timers, sockets and streams you did not await are cut off.
- **Throwing for an expected result.** A thrown error logs an error line and exits with `-1`. Report "nothing to do" or "found problems" with `process.exitCode = 1` and return.
- **Heavy module-level code.** Every file in the command folders is imported on every `spinajs` call, for every command. Keep imports and top-level code cheap; do I/O in `execute()` or `resolve()`.

## See also

- [Commands](../02-commands.md)
- [Arguments and options](../03-arguments-and-options.md)
- [Take option values from flags, environment and configuration](02-option-values.md)
- [Test a command end to end](07-test-a-command.md)
