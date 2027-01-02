# Test a command end to end

Run a command in a test exactly as `spinajs` would: real discovery, real argument parsing, your configuration, and fakes in place of the services the command uses. Assert on what it did, its exit code and its parse errors.

## When to use

- A command has logic worth testing: argument handling, exit codes, calls into services.
- You want to prove that a bad command line fails before the command touches anything.

## What you need

- Packages: `@spinajs/cli`, `@spinajs/di`, `@spinajs/configuration`, `@spinajs/log`
- A test runner that runs TypeScript. The sample uses `node:test`; `describe`/`it` from mocha work the same.

## Steps

1. Give the test a configuration: a `FrameworkConfiguration` subclass whose `onLoad()` adds your command folder to `system.dirs.cli` and silences the logger.
2. Register fakes for the command's services with `DI.register(Fake).as(Real)`.
3. For each run, clear the DI cache, resolve the configuration, register an argv provider that returns the command line, and resolve `Cli`. The command runs inside that resolve.
4. Assert on the fakes and on `process.exitCode`. A bad command line rejects with a `CommanderError`.

```ts sample
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { Autoinject, DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { Argument, Cli, CLI_ARGV_PROVIDER, CliCommand, Command, CommanderError, Option } from '@spinajs/cli';
import { Log, Logger } from '@spinajs/log';

// The service and the command live in src/; they are inlined to keep the sample complete.
export class Mailer {
  public async send(to: string, subject: string): Promise<void> {
    throw new Error(`no SMTP in this sample: ${to} ${subject}`);
  }
}

// src/cli/RemindUser.ts
@Command('users:remind', 'Sends a reminder to one user')
@Argument('login', true, 'user login')
@Option('-s, --subject <text>', true, 'mail subject')
export class RemindUserCommand extends CliCommand {
  @Logger('users')
  protected Log: Log;

  @Autoinject()
  protected Mailer: Mailer;

  public async execute(login: string, options: { subject: string }): Promise<void> {
    if (login === 'ghost') {
      this.Log.error({ login }, 'unknown user ${login}');
      process.exitCode = 1;
      return;
    }
    await this.Mailer.send(login, options.subject);
  }
}

class FakeMailer extends Mailer {
  public static Sent: Array<{ to: string; subject: string }> = [];

  public async send(to: string, subject: string): Promise<void> {
    FakeMailer.Sent.push({ to, subject });
  }
}

class TestConfiguration extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
      system: { dirs: { cli: [join(process.cwd(), 'src', 'cli')] } },
    };
  }
}

// Registrations survive DI.clearCache(), so this one holds for every run of the file.
DI.register(FakeMailer).as(Mailer);

async function runCli(...args: string[]): Promise<void> {
  DI.clearCache();
  DI.register(TestConfiguration).as(Configuration);
  await DI.resolve(Configuration);

  // commander skips the first two entries, as it skips `node` and the script
  DI.register(() => ['node', 'spinajs', ...args]).asToken(CLI_ARGV_PROVIDER);
  await DI.resolve(Cli);
}

describe('users:remind', () => {
  afterEach(() => {
    FakeMailer.Sent = [];
    process.exitCode = undefined;
  });

  it('mails the user', async () => {
    await runCli('users:remind', 'ann', '--subject', 'Your trial ends tomorrow');
    assert.deepEqual(FakeMailer.Sent, [{ to: 'ann', subject: 'Your trial ends tomorrow' }]);
  });

  it('reports an unknown user with exit code 1', async () => {
    await runCli('users:remind', 'ghost', '-s', 'Hello');
    assert.equal(process.exitCode, 1);
    assert.equal(FakeMailer.Sent.length, 0);
  });

  it('rejects a missing --subject before the command runs', async () => {
    await assert.rejects(runCli('users:remind', 'ann'), CommanderError);
    assert.equal(FakeMailer.Sent.length, 0);
  });
});
```

## How it works

`Cli` does not read `process.argv` itself: it resolves the `CLI_ARGV_PROVIDER` factory and parses what it returns. The last registration wins and a factory is called on every resolve. `Cli` is a singleton, so a second `DI.resolve(Cli)` in the same container would return the cached instance without parsing again; `DI.clearCache()` drops the cached `Cli`, configuration and services but keeps the registrations. Commander errors are thrown, not turned into `process.exit()`, because `Cli` calls `exitOverride()` on every command. See [Argv provider](../06-argv-provider.md) and [`Cli` service](../07-cli-service.md).

## Variations

- **Test the hooks too.** A [`CliCommandHook`](04-wrap-every-command.md) registered in the test (`DI.register(MyHook).as(CliCommandHook)`) wraps the command like in production, and its options are parsed from the same argv.
- **Test `onCreation` options.** Options added in `onCreation` are parsed in the same run, so `runCli('cmd', '--added-option', 'x')` covers them.
- **Assert the error code.** `CommanderError` has `code`, for example `'commander.missingMandatoryOptionValue'` or `'commander.invalidArgument'`: `assert.rejects(run, (e: CommanderError) => e.code === 'commander.invalidArgument')`.

## Pitfalls

- **Forgetting the two leading argv entries.** `['users:remind', 'ann']` loses the command name and prints the help.
- **No `DI.clearCache()` between runs.** The second run reuses the first `Cli` and runs nothing.
- **Leaking `process.exitCode`.** A test that sets it makes the test process exit non-zero later. Reset it after each test.
- **The folder list is longer than yours.** `system.dirs.*` arrays concatenate, so the command folders of every installed `@spinajs` package are scanned and imported too. To scan only yours, override `resolve()` in the test configuration, call `await super.resolve()`, then `this.set(['system', 'dirs', 'cli'], [yourDir])`, as the package's own tests do.
- **Different command folders per test.** The listing of the command files is cached for the process, not per `Cli` or configuration: the folders the first run scanned are what every later run in that process sees. Use one command folder for all CLI tests of a test process.
- **Test files in the scanned folder.** Every `.ts` and `.js` file below `system.dirs.cli` is imported; keep tests outside it.

## See also

- [Argv provider](../06-argv-provider.md)
- [Write your first command](01-first-command.md)
- [Build your own CLI entry point](06-own-entry-point.md)
