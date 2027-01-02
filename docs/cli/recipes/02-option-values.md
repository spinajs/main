# Take option values from flags, environment and configuration

Give a command option a value that comes from the command line when given, from an environment variable in CI, or from the app's configuration per environment, and have it checked and converted before `execute()` runs.

## When to use

- A value differs per environment (an output folder, a port, a batch size) and should come from config unless the operator overrides it.
- CI passes a secret through an environment variable, never on the command line.
- A value must be a number, a date or one of a closed set, and bad input should fail with a clear message.
- Two flags must not be combined, or one flag should switch on another.

## What you need

- Packages: `@spinajs/cli`, `@spinajs/configuration`
- A command in a discovered folder ([Write your first command](01-first-command.md))

## Steps

1. Use the object form of `@Option` and set where the value comes from: `env` for an environment variable, `configKey` for a configuration path, `defaultValue` for a fixed fallback.
2. Add `choices` for a closed set and a `parser` to convert the raw string. Throw `InvalidArgumentError` from the parser for a commander-style message.
3. Use `conflicts`, `implies` and `preset` for the relations between flags. They take the camel-cased option names.

```ts sample
import { Log, Logger } from '@spinajs/log';
import { Argument, CliCommand, Command, InvalidArgumentError, Option } from '@spinajs/cli';

interface ArchiveOptions {
  out: string;
  batch: number;
  level: number | string;
  token?: string;
  compress?: string | boolean;
  dryRun?: boolean;
  verbose?: boolean;
  quiet?: boolean;
}

function positiveInt(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new InvalidArgumentError('Expected a positive integer.');
  }
  return n;
}

function isoDate(value: string): Date {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new InvalidArgumentError('Expected a date like 2026-10-01.');
  }
  return d;
}

// spinajs orders:archive 2026-01-01                       -> out from `orders.archiveDir`, batch 500
// spinajs orders:archive 2026-01-01 --batch 0             -> error: ... argument '0' is invalid. Expected a positive integer.
// spinajs orders:archive 2026-01-01 --level 2 --compress  -> compress = 'gzip' (the preset)
// spinajs orders:archive 2026-01-01 --dry-run --quiet     -> error: option '--dry-run' cannot be used with option '-q, --quiet'
@Command('orders:archive', 'Moves orders older than a date to the archive')
@Argument('before', true, 'archive orders placed before this date', undefined, isoDate)
@Option({ flags: '-o, --out <dir>', description: 'archive folder', configKey: 'orders.archiveDir' })
@Option('-b, --batch <size>', false, 'orders per batch', 500, positiveInt)
@Option({ flags: '-l, --level <n>', description: 'archive level', choices: ['1', '2', '3'], defaultValue: '1', parser: (v) => parseInt(v, 10) })
@Option({ flags: '-t, --token <token>', description: 'storage API token', env: 'ARCHIVE_TOKEN' })
@Option({ flags: '-c, --compress [codec]', description: 'compress the archive', choices: ['gzip', 'zstd'], preset: 'gzip' })
@Option({ flags: '--dry-run', description: 'only count the orders', implies: { verbose: true }, conflicts: 'quiet' })
@Option('-v, --verbose', false, 'print every order id')
@Option('-q, --quiet', false, 'print nothing')
export class ArchiveOrdersCommand extends CliCommand {
  @Logger('orders')
  protected Log: Log;

  public async execute(before: Date, options: ArchiveOptions): Promise<void> {
    if (!options.out) {
      this.Log.error('Set orders.archiveDir in the configuration or pass --out.');
      process.exitCode = 1;
      return;
    }

    // the '1' default is not parsed, a given --level is
    const level = typeof options.level === 'string' ? parseInt(options.level, 10) : options.level;
    this.Log.info(
      { before: before.toISOString(), out: options.out, archiveLevel: level, batch: options.batch, dryRun: options.dryRun === true },
      'archiving orders before ${before} to ${out}, level ${archiveLevel}, batch ${batch}, dry run: ${dryRun}',
    );
  }
}
```

4. Put the per-environment value in config. An environment file of the app (`orders.production.js`) wins over the common one when the command runs with `--env production`.

```ts sample title="src/config/orders.ts"
const config = {
  orders: {
    archiveDir: '/var/archive/orders',
  },
};

export default config;
```

```bash
ARCHIVE_TOKEN=s3cr3t npx spinajs orders:archive 2026-01-01 --env production
```

## How it works

For each option, the value is taken from the first source that has one:

| Priority | Source | Goes through `parser` |
| --- | --- | --- |
| 1 | The command line | yes |
| 2 | The `env` variable | yes |
| 3 | `implies` of another option that was used | no |
| 4 | `defaultValue`, else the `configKey` value | no |

`Cli` reads `configKey` with `Configuration.get()` once, while it builds the command tree, and hands it to commander as the default. With both `choices` and `parser`, the raw string is checked against `choices` first and then converted. Errors from parsing, `choices`, `conflicts` and required options stop the run before `onPreAction` and `execute()`, and the bin exits with `-1`. Details: [Arguments and options](../03-arguments-and-options.md#where-an-option-value-comes-from).

## Variations

- **Required option.** `@Option('-t, --tenant <id>', true, 'tenant id')` fails when the flag is missing. An `env` value still satisfies it; `defaultValue` and `configKey` are ignored.
- **Negatable flag.** `@Option('--no-color', false, 'disable colors')` gives `color: true` by default and `color: false` with the flag.
- **Closed set on an argument.** `@Argument({ name: 'period', required: true, choices: ['daily', 'weekly'] })` checks operands the same way.
- **Choices known only at runtime.** Add the option in `onCreation(command)`, which runs before the command parses and may be async: `command.addOption(new CommanderOption('--region <r>').choices(await this.regions()))`. See [Lifecycle hooks](../04-lifecycle-hooks.md#oncreation-add-what-the-decorators-cannot-express).

## Pitfalls

- **A default is never parsed.** `@Option('-r, --retries <n>', false, 'retries', '3', toInt)` gives the string `'3'` when the flag is omitted. Write the default in its final type (`3`). The same holds for `configKey` values and `implies` values, which is why the sample normalizes `level` from its `'1'` default.
- **Object-form `defaultValue` types.** The object form accepts `string | boolean | string[]`. For a number default use the positional form, as `--batch` does.
- **Required plus default.** A required option drops its default with the warning `Option ... is required; ignoring its default value`.
- **Wrong names in `conflicts` and `implies`.** They take the camel-cased key (`dryRun`), not the flag (`--dry-run`).
- **A required `@Argument` with a `defaultValue` and no `parser`** makes commander throw while `Cli` builds the tree, which breaks every command, not only this one.
- **Parsers that throw a plain `Error`** surface as a raw error instead of commander's formatted message. Throw `InvalidArgumentError`.

## See also

- [Arguments and options](../03-arguments-and-options.md)
- [Lifecycle hooks and commander access](../04-lifecycle-hooks.md)
- [Write your first command](01-first-command.md)
