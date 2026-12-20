# Ship commands with your own package

Publish a package whose commands appear in `spinajs` in every app that installs it, the way `@spinajs/orm-cli` adds `migrate-up` and `@spinajs/http` adds `http:controllers:cache`.

## When to use

- A reusable module (billing, search, an integration) needs admin or maintenance commands.
- Several commands share setup code, and each app should get them without copying files.

## What you need

- Packages: `@spinajs/cli`, `@spinajs/configuration`, `@spinajs/di`, `@spinajs/log`
- A package that compiles `src/` to `lib/`

## Steps

1. Keep the commands in their own folder, `src/cli/` (compiled to `lib/cli/`). Put a shared base class outside that folder, without `@Command`, so discovery does not list it.

```ts sample
import { Log, Logger } from '@spinajs/log';
import { Autoinject } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Argument, CliCommand, Command, Option } from '@spinajs/cli';

// src/billing-command.ts: shared by every billing command, never a command itself.
export abstract class BillingCommand extends CliCommand {
  @Logger('billing')
  protected Log: Log;

  @Autoinject()
  protected Config: Configuration;

  protected currency(): string {
    return this.Config.get<string>('billing.currency', 'EUR');
  }
}

// src/cli/invoices.ts: one file may export several commands.
@Command('billing:invoice', 'Issues an invoice for one customer')
@Argument('customer', true, 'customer id')
@Option('-a, --amount <amount>', true, 'amount to bill', undefined, (v) => parseFloat(v))
export class IssueInvoiceCommand extends BillingCommand {
  public async execute(customer: string, options: { amount: number }): Promise<void> {
    this.Log.info(`Invoice for ${customer}: ${options.amount.toFixed(2)} ${this.currency()}`);
  }
}

@Command({ nameAndArgs: 'billing:close-month', description: 'Closes the billing month', aliases: ['billing:close'] })
@Option('-m, --month <yyyy-mm>', true, 'month to close')
export class CloseMonthCommand extends BillingCommand {
  public async execute(options: { month: string }): Promise<void> {
    this.Log.info(`Closing ${options.month} in ${this.currency()}`);
  }
}
```

2. Add the command folder to `system.dirs.cli` from the package's own config file. `packageLibDirs(pkg, sub)` gives the folder under the app's `node_modules`, and the same path one level up for a process started from an app or build folder.

```ts sample
import { packageLibDirs } from '@spinajs/configuration';

// src/config/billing.ts of a package published as @spinajs/billing, compiled to lib/config/billing.js
const config = {
  system: {
    dirs: {
      cli: packageLibDirs('@spinajs/billing', 'cli'),
    },
  },
  billing: {
    currency: 'EUR',
  },
};

export default config;
```

3. `@spinajs/configuration` loads `node_modules/@spinajs/*/lib/config` by itself. A package outside the `@spinajs` scope is not searched. It can [register its config dir](../../configuration/03-config-files.md#packages-outside-the-spinajs-scope) for an app's own entry, but the `spinajs` bin never loads a registered dir (see [Command discovery](../05-command-discovery.md#ship-commands-from-your-own-package)). For the bin, the app adds the package's command folder in its own config. That makes the commands visible; the package's other config values still do not load. `system.dirs.*` arrays concatenate, so the app's own folders and those of other packages stay.

```ts sample
import { join, resolve } from 'path';
import { packageLibDirs } from '@spinajs/configuration';

// src/config/cli.ts of an app that installs @acme/billing
const config = {
  system: {
    dirs: {
      cli: [resolve(join(process.cwd(), 'lib', 'cli')), ...packageLibDirs('@acme/billing', 'cli')],
    },
  },
};

export default config;
```

4. Install the package in an app and check that the commands are found.

```bash
npx spinajs --help
npx spinajs configuration:dump -p system.dirs.cli
npx spinajs billing:invoice C-1001 --amount 49.90
```

## How it works

Package config files merge below the app's, and `system.dirs.cli` concatenates in every merge, so every installed package adds its folders to one list. `Cli` imports every file below those folders and lists each exported class; classes with `@Command` become commands, a `CliCommand` subclass without it is skipped with a warning, and other exports (helpers, constants) are skipped silently. Commands are resolved from DI only when invoked, so a command that needs a database does not break `spinajs --help` or the commands of other packages. See [Command discovery](../05-command-discovery.md#ship-commands-from-your-own-package) and [Config files](../../configuration/03-config-files.md#search-directories).

## Variations

- **Replace a command of another package** without changing its name, arguments or options: register a subclass with `DI.register(Sub).as(Shipped)` in your own entry point ([Build your own CLI entry point](06-own-entry-point.md#variations)).
- **Add an option to all commands of all packages** with a [`CliCommandHook`](04-wrap-every-command.md) in the command folder.
- **List the commands an app has without running one.** `DI.getRegisteredTypes('__cli_command__')` lists the `@Command` classes imported so far; `Cli.Commands` lists the discovered `@Command` classes, each once.

## Pitfalls

- **A base class inside `lib/cli`.** It is listed and skipped with `Command ... is not marked as command`. Keep it outside.
- **Extending a decorated command to make a second one.** The subclass inherits the parent's arguments and options. Share an undecorated abstract base instead.
- **Default exports.** When a module has a `default` export, the loader uses it in place of the namespace; export command classes by name.
- **Two commands with the same name.** Both are added and commander runs the first one registered. Prefix your commands with the package's area (`billing:`).
- **Config written in TypeScript only.** The config loader reads `.js`, `.cjs` and `.json` files; ship the compiled `lib/config`.

## See also

- [Command discovery](../05-command-discovery.md)
- [Commands](../02-commands.md#clicommand-a-shared-base-class-for-a-command-family)
- [Config files](../../configuration/03-config-files.md)
- [Write your first command](01-first-command.md)
