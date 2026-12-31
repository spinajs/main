# Argv provider

`Cli` does not read `process.argv` itself. It resolves the token `CLI_ARGV_PROVIDER` from DI and parses whatever array that returns. Replace the provider to drive commands from tests, from your own entry point, or from a source other than the process arguments.

## How it works

1. **Registration.** The bin's `src/args.ts` runs `DI.register(factory).asToken(CLI_ARGV_PROVIDER)` when `cli.js` imports it. It is not part of the package entry (`@spinajs/cli`), so a program that imports only `@spinajs/cli` has no provider.
2. **Resolution.** After building the command tree, `Cli.resolve()` calls `DI.resolve(CLI_ARGV_PROVIDER)`. A factory registration is called on every resolve, and the last registration under the token wins. With no registration, or when the factory returns `null`, `Cli` uses `process.argv` through the default filter.
3. **Default filter.** The default factory copies `process.argv` and removes `--app`, `--env`, `--apppath`, `--config-path` together with their value (`--env production`), and the single-token forms (`--env=production`).
4. **Empty check.** When the array has no entries after the first two (`node` and the script), `Cli` prints the program help and returns.
5. **Parse.** Otherwise `program.parseAsync(argv)` parses it with commander's default `{ from: 'node' }`: the first two entries are skipped.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Argv provider | `CLI_ARGV_PROVIDER`, a `Token<string[] \| null>` with the key `'__cli_argv_provider__'`; a factory `() => string[]`, called on each resolve; last registration wins | Factory in `src/args.ts`: `process.argv` minus `--app`, `--env`, `--apppath`, `--config-path` and their values | none shipped | `DI.register(() => [...]).asToken(CLI_ARGV_PROVIDER)` before `DI.resolve(Cli)` |

The returned array must keep the Node layout: two leading entries (any strings), then the command and its arguments.

### Argv provider: custom implementation

Register a factory when you run `Cli` yourself. Two common reasons:

- **Tests.** Run one command with fixed arguments, as `packages/cli/test/cli.test.ts` does.
- **Custom entry points.** Your own bin has extra options of its own to strip.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Cli, CLI_ARGV_PROVIDER } from '@spinajs/cli';
import '@spinajs/log';

/** Options this tool reads itself and must hide from commander. */
const TOOL_OPTIONS = ['--app', '--env', '--apppath', '--config-path', '--profile'];

function stripToolOptions(argv: string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (TOOL_OPTIONS.some((o) => arg.startsWith(`${o}=`))) continue;
    if (TOOL_OPTIONS.includes(arg)) {
      i++;
      continue;
    }
    result.push(arg);
  }
  return result;
}

export async function main(): Promise<void> {
  DI.register(() => stripToolOptions(process.argv)).asToken(CLI_ARGV_PROVIDER);

  await DI.resolve(Configuration);
  await DI.resolve(Cli);
}
```

## Important behaviour

- Without a registered provider, `Cli` parses `process.argv` minus the four framework options, as the `spinajs` bin does. Register a provider only to parse something else.
- The provider runs after the tree is built and after every command file is imported. A command file can therefore register a provider at import time and override the default; avoid that, it changes argv for every command.
- The default filter removes the token after `--app`, `--env`, `--apppath` or `--config-path` even when it looks like another option: `spinajs --env --help` drops `--help`.
- `Cli` is a singleton. Resolving it a second time in the same container returns the cached instance without parsing again; tests call `DI.clearCache()` between runs.

## Best practices

- In tests, register the provider right before `DI.resolve(Cli)` and clear the DI cache between tests, so each test gets a fresh `Cli` and its own argv.
- Keep the two leading entries (`'node', 'script.js'`) in hand-written arrays; without them commander skips your command name.

## Patterns and antipatterns

```ts
// Don't: commander skips the first two entries, so 'cache:warm' and '--all' are lost and the help is printed
DI.register(() => ['cache:warm', '--all']).asToken(CLI_ARGV_PROVIDER);

// Do
DI.register(() => ['node', 'spinajs', 'cache:warm', '--all']).asToken(CLI_ARGV_PROVIDER);
```

## Examples

### Test a command end to end

```ts sample
import { strict as assert } from 'assert';
import { join } from 'path';
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { Cli, CLI_ARGV_PROVIDER, CliCommand, Command, Option } from '@spinajs/cli';
import '@spinajs/log';

// Lives in test/commands/WarmCache.ts, the scanned directory; inlined here to keep the sample complete.
@Command('cache:warm', 'Fills the cache')
@Option('-a, --all', false, 'warm every region')
export class WarmCacheCommand extends CliCommand {
  public static lastRun: { all?: boolean } | undefined;

  public async execute(options: { all?: boolean }): Promise<void> {
    WarmCacheCommand.lastRun = options;
  }
}

/** Test configuration: silent logger, scans test/commands. */
class TestConfiguration extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
      system: { dirs: { cli: [join(process.cwd(), 'test', 'commands')] } },
    };
  }
}

export async function warmCacheRunsWithAll(): Promise<void> {
  DI.clearCache();
  DI.register(TestConfiguration).as(Configuration);
  await DI.resolve(Configuration);

  DI.register(() => ['node', 'spinajs', 'cache:warm', '--all']).asToken(CLI_ARGV_PROVIDER);
  await DI.resolve(Cli);

  assert.deepEqual(WarmCacheCommand.lastRun, { all: true });
}
```

## Related

- [Running the CLI](01-running-the-cli.md#framework-options): the options the default provider removes.
- [`Cli` service](07-cli-service.md): where the provider is resolved, and running `Cli` from your own entry point.
