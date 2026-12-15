# CLI command

A maintenance command of your app with an argument and a flag, run through the `spinajs` bin. Packages: `@spinajs/cli`.

## The code

```ts sample title="src/cli/purge-sessions.ts"
import { Argument, CliCommand, Command, Option } from '@spinajs/cli';

@Command('sessions:purge', 'Purge sessions older than a number of days')
@Argument('days', true, 'age in days')
@Option('-d, --dry-run', false, 'count the sessions without deleting them')
export class PurgeSessions extends CliCommand {
  public async execute(days: string, options: { dryRun?: boolean }): Promise<void> {
    const cutoff = new Date(Date.now() - Number(days) * 24 * 3600 * 1000);
    console.log(`${options.dryRun ? 'Would purge' : 'Purging'} sessions older than ${cutoff.toISOString()}`);
  }
}
```

```ts sample title="src/config/system.ts"
import { join } from 'node:path';

export default {
  system: {
    dirs: { cli: [join(process.cwd(), 'lib', 'cli')] },
  },
};
```

Run it after the build:

```sh
npx spinajs sessions:purge 30 --dry-run
npx spinajs --help
```

## What happens

1. The `spinajs` bin loads the configuration. `system.dirs.cli` collects the directories of every installed `@spinajs/*` package and the app's own `lib/cli`, because config arrays of `system.dirs.*` concatenate.
2. It imports every `.js` and `.ts` file (not `.d.ts`) below those directories and keeps the exported classes that carry `@Command`.
3. Each one becomes a command: `sessions:purge <days>` with the `--dry-run` flag, listed by `--help` with its description.
4. On `sessions:purge 30 --dry-run` the class is resolved from the container only then, so `@Autoinject` and `@Config` properties work, and `execute('30', { dryRun: true })` runs. Arguments arrive as strings unless the `@Argument` names a parser.

## Next

- [Commands](../cli/02-commands.md): command classes, aliases and shared base classes.
- [Arguments and options](../cli/03-arguments-and-options.md): parsers, defaults and variadic arguments.
- [Command discovery](../cli/05-command-discovery.md): directories, the manifest and load order.
