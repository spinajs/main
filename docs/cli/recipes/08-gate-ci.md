# Gate a CI pipeline on spinajs commands

Fail a pull request when the app's wiring is broken, its API changed incompatibly, the generated client is stale or migrations are pending, using the commands the `spinajs` bin ships and checks of your own.

## When to use

- Problems that only show at boot (a missing registration, a route clash, a bad `system.dirs`) should fail CI, not the deploy.
- Client code generated from the app must stay in sync with it.
- A deploy must stop while a migration is pending or failed.
- A team-specific rule (required config keys, a feature flag) needs a CI check.

## What you need

- Packages: `@spinajs/cli`, plus the optional peers of the commands you use: `@spinajs/compiler` for `build` and `doctor`, `@spinajs/client` for `generate:client`, `@spinajs/orm-cli` for `migrate-status`
- A built app (`npm run build`), run from its folder

## Steps

1. Build the manifest and check it. `build` exits with `1` on an analyzer error, and on a warning of the app with `--fail-on-warning`; the warnings of installed packages are printed and do not count, in `doctor --fail-on warning` either. `doctor` reads the manifest; `--config` also checks `system.dirs` and conditional registrations against the loaded configuration, and `--format github` prints workflow annotations.

```bash
npx spinajs build --tsconfig tsconfig.json --out app.manifest.json --fail-on-warning
npx spinajs doctor --manifest app.manifest.json --config --format github --fail-on warning --env production
```

2. Compare the manifest with the one of the target branch, and fail on a breaking change. Write the report with `--out`: stdout also carries the framework log.

```bash
npx spinajs manifest:diff base.manifest.json app.manifest.json --fail-on breaking --out manifest-diff.md
```

3. Check that the committed client matches the app. `--check` writes nothing and exits with `1` when a generated file is missing or differs; pass the same flags the app uses to generate it.

```bash
npx spinajs generate:client --manifest app.manifest.json --out src/generated/client.ts --check
```

4. Before a deploy, stop on pending or failed migrations. `migrate-status` exits with `1` while one is pending or failed.

```bash
npx spinajs migrate-status --app api --env production
```

5. Add your own checks as commands that report with `process.exitCode`.

```ts sample
import { Log, Logger } from '@spinajs/log';
import { Autoinject } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { CliCommand, Command, Option } from '@spinajs/cli';

// spinajs config:require --keys db.connections mail.from --env production
@Command('config:require', 'Exits with code 1 when a configuration key is missing')
@Option({ flags: '-k, --keys <path...>', description: 'dotted configuration paths', defaultValue: ['mail.from', 'http.port'] })
export class RequireConfigCommand extends CliCommand {
  @Logger('config')
  protected Log: Log;

  @Autoinject()
  protected Config: Configuration;

  public async execute(options: { keys: string[] }): Promise<void> {
    const missing = options.keys.filter((key) => this.Config.get(key) === undefined);
    missing.forEach((key) => this.Log.error({ key }, 'MISSING ${key}'));
    if (missing.length > 0) {
      process.exitCode = 1;
    }
  }
}
```

6. Put the steps in the pipeline. Pass `--app` and `--env` to every call that reads configuration, so CI checks the configuration the deployed app uses.

```yaml
- run: npm ci && npm run build
- run: npx spinajs build --fail-on-warning
- run: npx spinajs doctor --config --format github --env production
- run: npx spinajs generate:client --check
- run: npx spinajs config:require --keys mail.from db.connections --env production
```

## How it works

Every command ends through the bin's exit path: it calls `process.exit(process.exitCode ?? 0)` when the command settles, and `process.exit(-1)` (255 on POSIX) when a command throws, the command line is wrong or the configuration cannot be loaded. The shipped check commands report findings with exit code `1`, so a pipeline can tell "the check found problems" (1) from "the check could not run" (255). See [Running the CLI](../01-running-the-cli.md#exit-codes) and [Command reference](../08-command-reference.md#exit-codes).

## Variations

- **Annotate the pull request.** `doctor --format github` prints GitHub Actions workflow annotations; `--format json` prints one JSON line for other tools.
- **Machine-readable diff.** `manifest:diff --format json --out diff.json` for a bot that comments on the pull request. The full workflow is in [Manifest diff and CI](../../manifest/diff-and-ci.md).
- **API documents.** `generate:openapi` and `generate:asyncapi` write the API documents from the same manifest; commit them and diff them in CI.
- **Authorization assertions.** `spinajs authz:verify --format github` checks the app's authorization assertions against its policy IR ([Command reference](../08-command-reference.md#authzverify)).

## Pitfalls

- **Reading a report from stdout.** The welcome line and other log output go to stdout before the command's own output. Use `--out` where a command has it.
- **A missing optional peer.** A command whose package is not installed fails with `install <package> to use <command>` and exit code 255; add the package to the app's dev dependencies.
- **Different flags locally and in CI.** `generate:client --check` compares only the files the given flags generate. Keep the flags in an npm script and call the script in both places.
- **Running from the wrong folder.** `build` warns with `CLI001` when the working directory is not the `tsconfig` folder. Run every step from the app's folder.

## See also

- [Command reference](../08-command-reference.md)
- [Running the CLI](../01-running-the-cli.md)
- [spinajs doctor](../../compiler/doctor.md)
- [Manifest diff and CI](../../manifest/diff-and-ci.md)
- [Write your first command](01-first-command.md)
