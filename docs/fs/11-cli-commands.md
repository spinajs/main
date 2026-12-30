# CLI commands

The package ships `spinajs fs-*` commands that run any provider operation from a terminal: list, read, write, copy, move, hash, zip. They use your application's `fs` configuration, so `fs-ls uploads` lists the same `uploads` provider your code uses.

## How it works

1. The package config adds its compiled `cli` directory to `system.dirs.cli`. `@spinajs/cli` discovers the commands there.
2. You run `spinajs <command> <fs> ...`; the first argument is a provider name.
3. The `spinajs` binary runs every `Bootstrapper`, `FsBootstrapper` included, and boots the configuration.
4. Each command lists `fsService` in its `@Command` `dependencies`, so `@spinajs/cli` resolves it before it creates the command. An application that already resolved `fsService` gets the same instance back.
5. The command calls the matching helper or provider method, eg. `fs-cp` calls `copy(src, dst, fs, dstFs)`.
6. Results go to the `fs` logger. The commands do not catch errors: `@spinajs/cli` logs a failure with its cause to the `CLI` logger, prints the message to stderr and ends with exit code `255` ([exit codes](../cli/01-running-the-cli.md#exit-codes)).

## Commands

| Command | Arguments | Options | Does |
| --- | --- | --- | --- |
| `fs-describe` | | | Lists every provider and its class. |
| `fs-ls` | `<fs> [path]` | | Lists a directory; `path` defaults to `/`. |
| `fs-stat` | `<fs> <path>` | | Prints type, size and the three dates. |
| `fs-cat` | `<fs> <path>` | `-e, --encoding <encoding>` (default `utf-8`) | Prints a file. |
| `fs-exists` | `<fs> <path>` | | Prints whether the path exists. The exit code is `0` either way. |
| `fs-hash` | `<fs> <path>` | `-a, --algo <algo>` | Prints the file digest. |
| `fs-info` | `<fs> <path>` | | Prints `metadata()` as JSON. |
| `fs-mkdir` | `<fs> <path>` | | Creates a directory with its parents. |
| `fs-write` | `<fs> <path>` | `-c, --content <content>`, `-f, --from-file <fromFile>`, `-e, --encoding <encoding>` (default `utf-8`) | Writes inline text, or a local file's bytes. One of `-c` or `-f` is required. |
| `fs-rm` | `<fs> <path>` | | Deletes a file or directory. |
| `fs-cp` | `<fs> <src> <dst>` | `-d, --dst-fs <dstFs>` | Copies, to another provider with `-d`. |
| `fs-mv` | `<fs> <src> <dst>` | `-d, --dst-fs <dstFs>` | Moves, to another provider with `-d`. |
| `fs-upload` | `<fs> <src> [dst]` | | Uploads a local file; `dst` defaults to its base name. |
| `fs-download` | `<fs> <path>` | | Prints a local path to the file. |
| `fs-zip` | `<fs> <paths>` | `-o, --out <out>`, `-d, --dst-fs <dstFs>` | Zips comma-separated paths. Without `-d` the archive goes to `fs-temp` (for `fsNative` sources). |
| `fs-unzip` | `<fs> <src> [dst]` | `-d, --dst-fs <dstFs>` | Extracts an archive, into another provider with `-d`. Without `dst` it goes to a new UUID directory. |

```sh
spinajs fs-describe
spinajs fs-ls uploads incoming
spinajs fs-write documents notes/today.txt --content "release at 15:00"
spinajs fs-cp documents invoices/2024 invoices/2024 --dst-fs archive
spinajs fs-zip documents "invoices,contracts" --out backup.zip --dst-fs archive
spinajs fs-hash uploads incoming/video.mp4 --algo sha512
```

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `system.dirs.cli` | `string[]` | includes `node_modules/@spinajs/fs/lib/cli` under `WORKSPACE_ROOT_PATH` (or `cwd`) and one directory up | directory paths | Where `@spinajs/cli` finds commands. Set `WORKSPACE_ROOT_PATH` when you run `spinajs` from another directory. |
| `system.cli.imports` | `string[]` | `[]` | file paths | List a module that imports `@spinajs/log` and the package of every other provider you use, such as `@spinajs/fs-s3`. See [Running the CLI](../cli/01-running-the-cli.md#configuration). |

Provider configuration is the same as for the application: see [Providers and configuration](01-providers-and-configuration.md#configuration).

The `spinajs` binary loads your config files, not your application. When nothing loads `@spinajs/log`, a command does its work but prints no result, because it writes the result with its logger. A module that only has imports is enough:

```ts title="src/files.ts"
import '@spinajs/log';
import '@spinajs/fs-s3'; // only when a provider uses it
```

```ts title="src/config/cli.ts"
export default {
  system: {
    cli: {
      // the built file, since the binary runs on lib/
      imports: ['./lib/files.js'],
    },
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `fs-*` commands | `@Command(...)` classes extending `CliCommand` from `@spinajs/cli` | the 16 commands above | none | Write your own command in a directory listed in `system.dirs.cli` and list `fsService` in its `dependencies`. |

### Custom command: disk usage of a directory

```ts sample
import { Argument, CliCommand, Command } from '@spinajs/cli';
import { Log, Logger } from '@spinajs/log-common';
import { fs, fsService, getFs } from '@spinajs/fs';

@Command({
  nameAndArgs: 'fs-du',
  description: 'Prints the total size of a directory in a filesystem',
  dependencies: [fsService],
})
@Argument('fs', true, 'Name of filesystem to use')
@Argument('path', false, 'Directory to measure ( defaults to fs root )')
export class FsDuCommand extends CliCommand {
  @Logger('fs')
  protected Log: Log;

  public async execute(fsName: string, path?: string): Promise<void> {
    const total = await this.size(getFs(fsName), path ?? '/');
    this.Log.info({ path: path ?? '/', fsName, total }, '${path} ( fs: ${fsName} ): ${total} bytes');
  }

  protected async size(provider: fs, dir: string): Promise<number> {
    let total = 0;
    for (const name of await provider.list(dir)) {
      const child = dir === '/' ? name : `${dir}/${name}`;
      const info = await provider.stat(child);
      total += info.IsDirectory ? await this.size(provider, child) : info.Size ?? 0;
    }
    return total;
  }
}
```

Compile it into a directory you add to `system.dirs.cli`, then run `spinajs fs-du uploads incoming`.

## Important behaviour

- A failing command throws, and `spinajs` exits with code `255`. A custom command should throw too, and set `process.exitCode` only for a result of its own, eg. `1` for "found something".
- `fs-hash` without `--algo` labels the digest with `fs.hasher.defaultAlgorithm` (`sha256` unless set).
- `fs-write --from-file` writes the bytes unchanged; `--encoding` applies to `--content` only.
- `fs-cat` prints through the `fs` logger, whose layout may change the text. Use it to look at a text file you trust; use `fs-download` to get the exact content of any other file.
- `fs-download` on a local provider prints the existing path and copies nothing.
- The commands call the providers, so registered [middlewares](07-middlewares.md) (eg. `AuthzFsMiddleware`) apply to them.

## Best practices

- Run `fs-describe` first on a new environment to check that every provider booted.
- Use `fs-cp --dst-fs` and `fs-zip --dst-fs` for ad-hoc backups between providers instead of shell copies, so `basePath` sandboxing applies.

## Related

- [File operations](02-file-operations.md): what each command calls.
- [Providers and configuration](01-providers-and-configuration.md): the providers the commands see.
