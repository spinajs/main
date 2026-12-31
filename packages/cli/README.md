# `@spinajs/cli`

Command line tools from DI-managed classes, built on [commander](https://github.com/tj/commander.js). You declare a command with `@Command`, `@Argument` and `@Option`; the `spinajs` bin finds it, parses its arguments and runs it with injection, logging and configuration at hand.

## Install

```sh
npm install @spinajs/cli
```

## Usage

```ts
import { Log, Logger } from '@spinajs/log';
import { Argument, CliCommand, Command, Option } from '@spinajs/cli';

@Command('greet', 'Greets a user')
@Argument('name', true, 'who to greet')
@Option('-l, --loud', false, 'shout the greeting', false)
export class GreetCommand extends CliCommand {
  @Logger('greet')
  protected Log: Log;

  public async execute(name: string, options: { loud: boolean }): Promise<void> {
    const msg = `Hello, ${name}!`;
    this.Log.info(options.loud ? msg.toUpperCase() : msg);
  }
}
```

List the folder of the file in `system.dirs.cli`, then run `npx spinajs greet World --loud`.

## Documentation

- [Package overview](../../docs/cli/README.md)
- [Running the CLI](../../docs/cli/01-running-the-cli.md)
- [Commands](../../docs/cli/02-commands.md)
- [Arguments and options](../../docs/cli/03-arguments-and-options.md)
- [Lifecycle hooks and commander access](../../docs/cli/04-lifecycle-hooks.md)
- [Command discovery](../../docs/cli/05-command-discovery.md)
- [Argv provider](../../docs/cli/06-argv-provider.md)
- [`Cli` service](../../docs/cli/07-cli-service.md)
- [Command reference](../../docs/cli/08-command-reference.md)
- [Commands of other packages](../../docs/cli/09-commands-of-other-packages.md)
- [Recipes](../../docs/cli/recipes/README.md)
