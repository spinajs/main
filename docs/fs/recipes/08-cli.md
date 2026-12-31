# Inspect and fix files from the terminal

The package ships `spinajs fs-*` commands that run provider operations against your application's own `fs` configuration. Use them to check that providers booted, look at files, copy between providers and take backups, with the same sandboxing and middlewares the application has.

## When to use

- A new environment: check that every provider is configured and reachable.
- Support work: look at a user's file, its size, dates, hash or metadata.
- Ad-hoc maintenance: copy or zip a folder from one provider to another, without shell access to the bucket or disk.

## What you need

- Packages: `@spinajs/fs`, `@spinajs/cli`, `@spinajs/log`
- A module that imports `@spinajs/log` and the packages of your other providers, listed in `system.cli.imports`: see [CLI commands](../11-cli-commands.md#configuration).
- The application's configuration with `fs.providers`. The package config adds its commands to `system.dirs.cli`, found under `node_modules/@spinajs/fs` of `WORKSPACE_ROOT_PATH` or the current directory.

## Steps

1. List the providers and their classes.

```sh
spinajs fs-describe
```

2. Look around a provider. The first argument of every command is a provider name; paths are relative to its root.

```sh
spinajs fs-ls uploads incoming
spinajs fs-stat uploads incoming/report.pdf
spinajs fs-cat documents notes/today.txt
spinajs fs-hash uploads incoming/report.pdf --algo sha512
spinajs fs-info avatars 42.png
```

3. Change files.

```sh
spinajs fs-mkdir documents notes
spinajs fs-write documents notes/today.txt --content "release at 15:00"
spinajs fs-upload documents ./local/contract.pdf contracts/contract.pdf
spinajs fs-rm documents notes/old.txt
```

4. Move data between providers with `--dst-fs`.

```sh
spinajs fs-cp documents invoices/2024 invoices/2024 --dst-fs archive-disk
spinajs fs-zip documents "invoices,contracts" --out backup.zip --dst-fs archive-disk
spinajs fs-unzip archive-disk backup.zip restored --dst-fs documents
```

## How it works

1. `spinajs` runs every `Bootstrapper` (including `FsBootstrapper`) and loads the configuration.
2. Each command names `fsService` in its `dependencies`, so the providers exist before the command runs.
3. It calls the matching provider method or helper: `fs-cp` copies, `fs-zip` zips, and so on.
4. Results go to the `fs` logger. A failure is thrown: `spinajs` prints the message to stderr, logs the whole error to the `CLI` logger and exits with code `255`, so scripts can test the exit code.

Because the commands call the providers, path normalisation and every registered [middleware](../07-middlewares.md) apply: `fsReadOnly` refuses writes here too, and `AuthzFsMiddleware` checks access.

See [CLI commands](../11-cli-commands.md) for every command and option.

## Variations

- **Your own command.** Write a `CliCommand` with `@Command()` and `@Argument()` from `@spinajs/cli`, list `fsService` in the `dependencies` of `@Command()`, and compile it into a directory listed in `system.dirs.cli`. A disk-usage command is in [Custom command](../11-cli-commands.md#custom-command-disk-usage-of-a-directory).
- **Binary content.** `fs-write --from-file <path>` writes a local file's bytes unchanged; `--encoding` applies only to `--content`.
- **Exact content.** `fs-cat` prints through the logger, for a quick look at a text file you trust. Use `fs-download` for anything else.
- **Where a file is on disk.** `fs-download` prints a local path: the file itself on `fsNative`, a downloaded copy on remote providers.

## Pitfalls

- **Running from another directory.** The commands are found through `system.dirs.cli`. Set `WORKSPACE_ROOT_PATH` to the application root.
- **`fs-zip` without `--dst-fs`** writes the archive to `fs-temp` for `fsNative` sources. Configure `fs-temp`, or name the destination.
- **Testing for exit code `1`.** A failed command ends with `255`. Test for "not `0`".
- **Writing through the backend name.** `fs-write archive-disk ...` bypasses a read-only wrapper named `archive`. Use the name the rule is attached to.

## See also

- [CLI commands](../11-cli-commands.md)
- [Providers and configuration](../01-providers-and-configuration.md)
- [Give code a read-only view of files](05-read-only-view.md)
