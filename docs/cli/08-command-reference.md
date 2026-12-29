# Command reference

Every command `@spinajs/cli` ships, with its options. The commands of other packages are listed in [Commands of other packages](09-commands-of-other-packages.md).

## Framework options

These work with every command. `@spinajs/configuration` consumes them and the argv provider strips them before commander parses ([Running the CLI](01-running-the-cli.md#framework-options)).

| Option | Meaning |
| --- | --- |
| `--app <name>` | Application whose config is loaded |
| `--env <name>` | Environment |
| `--apppath <path>` | Applications base directory |
| `--config-path <path>` | One extra config folder |
| `--help`, `--version` | Help, and the installed `@spinajs/cli` version |

## Commands of `@spinajs/cli`

| Command | Needs | What it does |
| --- | --- | --- |
| `build` | `@spinajs/compiler` | Analyzes the app and writes `app.manifest.json` |
| `doctor` | `@spinajs/compiler` | Checks the manifest for wiring, routing and configuration problems |
| `upgrade` | `@spinajs/codemods` | Applies the codemods of a major version |
| `manifest:diff <base> <head>` | none | Compares two manifests and classifies breaking changes |
| `generate:openapi` | `@spinajs/openapi` | Writes an OpenAPI 3.1 document from a manifest |
| `generate:asyncapi` | `@spinajs/asyncapi` | Writes an AsyncAPI 3.0 document from a manifest |
| `generate:client` | `@spinajs/client` | Writes a typed HTTP client and socket contracts |
| `generate:config-types` | `@spinajs/compiler` | Writes the `ConfigPaths` declarations |
| `configuration:dump` | none | Prints the resolved configuration |
| `authz:verify` | `@spinajs/authz-verify` | Checks an app's authorization assertions against its policy IR |
| `authz:export` | `@spinajs/authz-ir` | Writes the policy IR as an OpenFGA model |
| `authz:import <model>` | `@spinajs/authz-ir` | Turns an OpenFGA model into an `authz.rebac` config fragment |

The packages in the "Needs" column are optional peers of `@spinajs/cli`. A command whose package is missing fails with `install <package> to use <command>` (`authz:export` and `authz:import`: `install @spinajs/authz-ir to use the authz commands`; `upgrade`: `install @spinajs/codemods to use upgrade: npm i -D @spinajs/codemods`). When the package is there and one of its own dependencies is missing, the command fails with Node's error, which names that dependency.

### `build`

```sh
spinajs build [--tsconfig <path>] [-o, --out <path>] [--no-schemas] [--fail-on-warning] [--allow-no-dirs] [--authz-ir <path>]
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--tsconfig <path>` | `tsconfig.json` | Application `tsconfig`; its folder is the application root and must hold the `package.json` |
| `-o, --out <path>` | `app.manifest.json` | Manifest to write |
| `--schemas` / `--no-schemas` | `--schemas` | Derive JSON Schemas from TypeScript types, or skip derivation. Without schemas the app's socket contracts are not validated: a `require` boot fails and `prefer` warns |
| `--fail-on-warning` | off | Exit 1 on an analyzer warning of the app; a warning of an installed package is printed, marked `(from package <name>)`, and does not count |
| `--allow-no-dirs` | off | Build an app whose `system.dirs` name none of its folders. Without it that build fails. With it, nothing loads from the manifest except migrations under the default dirs: classes run only if something registers them |
| `--authz-ir <path>` | `authz.ir.json` | Policy IR written by `spinajs authz:compile`, relative to the application root. Its canonical text and SHA-256 go into the manifest's `authz` section as `ir` and `policyHash`. A missing file gives the info `AUTHZ010`; a file that is not a valid policy IR gives the warning `AUTHZ011` and is left out. A file that exists needs `@spinajs/authz-ir` |

Exit code 1 on an analyzer error, on `CMP007`, on `CLI002` (the written manifest fails its JSON Schema and is removed), and with `--fail-on-warning` on a warning of the app.

Diagnostics are printed as `severity CODE file:line message`, followed by a summary of services, controllers, routes, models, schemas and diagnostics by severity. An analyzer error always exits with code 1; a warning does so only with `--fail-on-warning`, and only a warning of the app: one with no source, or whose source is the app or a package `spinajs.doctor.ownPackages` lists. A warning from the fragment of another installed package (`CFG010` in `@spinajs/configuration`, say) is printed with `(from package <name>)` and counted apart in the summary, as `package warning(s)`.

The command reads `system.dirs` from the booted configuration. It always runs with `system.manifest.mode` `off`: it does not read the manifest it is about to write. An app class that discovery would not load stays in the manifest with `mountedBy`, is not loaded from it, and gets a `CMP006` warning. When no configured dir maps into the app, the command prints `CMP007`, exits with code 1 and writes nothing.

It warns with `CLI001` when the working directory is not the `tsconfig` folder. It checks the written manifest against the manifest JSON Schema, which the boot skips for a manifest whose hash matches: a manifest that fails is removed, with `CLI002` and exit code 1.

The manifest reflects the config of the build's `APP_ENV`; see [The app's own classes](../manifest/05-the-apps-own-classes.md).

The `summary` counts what the manifest loads, plus a `not loaded` row, and ends with the `hash` of the manifest it wrote: the value `manifest:diff` and `/telemetry/health` show. The manifest merges the fragments (`lib/manifest.fragment.json`) that the app's `@spinajs/*` dependencies ship.

### `doctor`

```sh
spinajs doctor [-m, --manifest <path>] [-c, --config] [-f, --format <format>] [--fail-on <severity>]
```

| Option | Default | Meaning |
| --- | --- | --- |
| `-m, --manifest <path>` | `app.manifest.json` | Manifest written by `spinajs build` |
| `-c, --config` | off | Also validate `system.dirs` and conditional registrations against the loaded configuration |
| `-f, --format <format>` | `text` | `text`, `json` or `github` (workflow annotations) |
| `--fail-on <severity>` | `error` | `warning` or `error`: the lowest severity that gives exit code 1. A warning of an installed package does not count |

Output goes to stdout: one line per diagnostic in the `text` and `github` formats, a single JSON line in `json`. A manifest that cannot be read is reported as a diagnostic with code `DOCTOR` and severity `error`, and the exit code is 1. Rules and formats: [spinajs doctor](../compiler/doctor.md).

### `upgrade`

```sh
spinajs upgrade --to 4 [--dry-run]
```

| Option | Meaning |
| --- | --- |
| `--to <major>` | Required. The only supported value is `4`; any other value throws `Unsupported target major` |
| `--dry-run` | List the files that would change, write nothing |

Run it from the package root: it visits the files `tsconfig.json` matches. It does not load the app's configuration, whose compiled files may still be those of the previous major, and it reads no manifest and sends no [usage data](../usage/README.md). It prints each changed file, and on stderr each warning to check by hand (`file:line message`) and each file left untouched because a transform failed; a failed file sets exit code 1. It warns when it found no source files. The steps before and after it, and what each codemod changes: [`@spinajs/codemods`](../codemods/README.md).

### `manifest:diff`

```sh
spinajs manifest:diff <base> <head> [--format <format>] [--fail-on <level>] [-o, --out <path>]
```

| Argument or option | Default | Meaning |
| --- | --- | --- |
| `<base>`, `<head>` | required | Two manifest files, the earlier and the later |
| `--format <format>` | `markdown` | `markdown` or `json` |
| `--fail-on <level>` | none | `breaking`: exit 1 when the diff holds a breaking change or the head lost its policy IR. `widening`: that, access that widened or could not be compared, and a removed or loosened personal-data declaration |
| `-o, --out <path>` | stdout | Write the report to this file; missing folders are created. Stdout also carries the framework log, so use `--out` whenever a tool reads the report |

Details, classification and the CI workflow: [Manifest diff and CI](../manifest/diff-and-ci.md).

### `generate:openapi`

```sh
spinajs generate:openapi [-m, --manifest <path>] [-o, --out <path>] [--title <title>] [--doc-version <version>] [--server-url <url>] [--base-path <path>] [--route-prefix <prefix>]
```

| Option | Default | Meaning |
| --- | --- | --- |
| `-m, --manifest <path>` | `app.manifest.json` | Application manifest |
| `-o, --out <path>` | `openapi.json` | Output file; missing folders are created |
| `--title <title>` | the app name | Document title |
| `--doc-version <version>` | `1.0.0` | Document version (`--version` belongs to the root command) |
| `--server-url <url>` | none | Adds one entry to `servers` |
| `--base-path <path>` | none | Literal path prefix, for example where a proxy mounts the app |
| `--route-prefix <prefix>` | `http.controllers.route.prefix` of the configuration | The route prefix the router applies |

With `http.etag: false` in the configuration the document shows no `ETag` and no 304 on cached routes. See [`@spinajs/openapi`](../openapi/README.md).

### `generate:asyncapi`

```sh
spinajs generate:asyncapi [-m, --manifest <path>] [-o, --out <path>] [--title <title>] [--doc-version <version>] [--server-url <url>]
```

| Option | Default | Meaning |
| --- | --- | --- |
| `-m, --manifest <path>` | `app.manifest.json` | Application manifest |
| `-o, --out <path>` | `asyncapi.json` | Output file; missing folders are created |
| `--title <title>` | the app name | Document title |
| `--doc-version <version>` | `1.0.0` | Document version |
| `--server-url <url>` | none | Server URL such as `ws://localhost:4557` |

See [`@spinajs/asyncapi`](../asyncapi/README.md).

### `generate:client`

```sh
spinajs generate:client [-m, --manifest <path>] [-o, --out <path>] [--module <name>] [--no-socket]
  [--hooks <list>] [--zod [--zod-mini] [--zod-replies] [--zod-unsupported <warn|error>]] [--models]
  [--socket-hooks] [--key-prefix <name>] [--server] [--next] [--mocks [--msw]]
  [--import-extension <js|ts|none>] [--check]
```

| Option | Default | Meaning |
| --- | --- | --- |
| `-m, --manifest <path>` | `app.manifest.json` | Application manifest |
| `-o, --out <path>` | `src/generated/client.ts` | Output file; companion files are written next to it, named after it (`client.zod.ts`). Missing folders are created. An `--out` ending in `.mts` writes every file as `.mts`, importing each other as `.mjs` (or as chosen by `--import-extension`). |
| `--module <name>` | `@spinajs/client/runtime` | Import path of the client runtime in the generated file |
| `--no-socket` | sockets included | Omit socket contracts |
| `--hooks <list>` | none | Comma-separated hooks targets: `react-query`, `swr` |
| `--zod` | off | Write zod schemas |
| `--zod-mini` | off | Use `zod/mini`; needs `--zod` |
| `--zod-replies` | off | Also write lenient reply schemas; needs `--zod` |
| `--zod-unsupported <warn\|error>` | `warn` | What to do with a keyword zod cannot express; needs `--zod`. Each diagnostic is printed to stderr either way; with `error` the command writes nothing and exits with code 1 |
| `--models` | off | Decode replies and encode requests into app types |
| `--socket-hooks` | off | Add socket hooks to the hooks files; needs `--hooks` |
| `--key-prefix <name>` | `spinajs` | First element of every generated query key |
| `--server` | off | Write the server-safe client |
| `--next` | off | Write the Next.js adapter; implies `--server` |
| `--mocks` | off | Write mock data and a fake client |
| `--msw` | off | Also write MSW handlers; needs `--mocks` |
| `--import-extension <js\|ts\|none>` | `js` | How the generated files import each other: `./client.js` as Node's ESM resolution needs, `./client.ts` for `allowImportingTsExtensions`, `./client` for a bundler such as Turbopack |
| `--check` | off | Write nothing. Exit with code 1 and list each generated file that is missing or differs from disk |

All generated files come from one read of the manifest, so they never disagree. A flag whose generator is not part of the installed `@spinajs/client` fails before anything is written, with `<flag> is not available in this version`. Update `@spinajs/client` when you see it.

Diagnostics of the generators (`ZOD001`...`ZOD005`, `MOCK001`, `MSW001`) are printed to stderr, one per line: `client.zod.ts: warning ZOD002 app/UserDto#/properties/email: <message>`. A warning never changes the exit code. With `--zod-unsupported error` the zod diagnostics are errors: nothing is written, `--check` compares nothing, the line `<n> generator diagnostic(s) are errors (--zod-unsupported error); no file was written or checked` follows the diagnostics on stderr, and the exit code is 1, as for a stale file under `--check`. The mock and MSW diagnostics are always warnings.

`--import-extension none` needs `.ts` files: TypeScript resolves an extensionless import to `client.ts`, never to `client.mts`. With an `--out` ending in `.mts` the command refuses it, writes nothing and fails with `generateClientFiles: importExtension 'none' needs fileExtension '.ts'; TypeScript does not resolve an extensionless import to .mts`. `generateClientFiles({ fileExtension: '.mts', importExtension: 'none' })` throws the same error.

`--check` replaces `generate:client` followed by `git diff --exit-code` in CI. It checks only the files the given flags generate, so a companion file left over from a dropped flag is not reported. Pass the same flags the app uses locally. It compares text with line endings normalised, so a Windows checkout with `autocrlf` is not reported as stale.

See [`@spinajs/client`](../client/README.md).

### `generate:config-types`

```sh
spinajs generate:config-types [-m, --manifest <path>] [-o, --out <path>] [--modules <list>]
```

| Option | Default | Meaning |
| --- | --- | --- |
| `-m, --manifest <path>` | `app.manifest.json` | Application manifest |
| `-o, --out <path>` | `src/spinajs-config.d.ts` | Declaration file to write |
| `--modules <list>` | all | Comma separated config modules; a name the manifest lacks is a warning |

The declarations type `Configuration.get()` and `@Config()`; see [Config types](../compiler/08-config-types.md).

```sh
spinajs generate:config-types --manifest app.manifest.json --out src/spinajs-config.d.ts --modules hooks
```

### `configuration:dump`

```sh
spinajs configuration:dump [-p, --path <path>]
```

Prints the whole resolved configuration to stdout as JSON, or the value at `--path`.

### `authz:verify`

```sh
spinajs authz:verify [--ir <path>] [-a, --assertions <path>] [-f, --format <format>] [-k, --bound <k>] [--require-solver] [--fail-on <severity>]
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--ir <path>` | `authz.ir.json` | Canonical policy IR (JSON) |
| `-a, --assertions <path>` | `authz.assertions.js` | Module whose default export is `defineAssertions(...)` |
| `-f, --format <format>` | `text` | `text`, `json` or `github` |
| `-k, --bound <k>` | `3` | Objects per type for the bounded engine, a whole number from 1 to 64 |
| `--require-solver` | off | Report a missing `z3-solver` (`AZV090`) as an error |
| `--fail-on <severity>` | `error` | `warning`, `error` or `bounded`: the lowest severity that gives exit code 1; `bounded` gives it on an error and on every assertion that is not proven exactly: a bounded holds (`AZV007`) and an undecided verdict (`AZV003` "not decided", `AZV090`), but not on an exact holds that only warns (`AZV003` "depends on opaque") |

`-k` sets how many objects of each type the bounded engine builds while it looks for a counterexample (`isolated` needs at least 2). `holds only up to k=N (not proven)` (`AZV007`, a warning) means no counterexample has at most N objects per type, not that none exists at any size. Any other value (`0`, `1.5`, `2abc`, `65`) is a usage error, reported while the command line is parsed, before the IR or the assertions are read: `error: option '-k, --bound <k>' argument '0' is invalid. The bound must be a whole number from 1 to 64.` The cap exists because time and memory grow between k² and k³: on a two-type test policy `-k 64` took about 19 s and 674 MB, and `-k 128` 78 s and 1.7 GB.

See [the verify command](../authz-verify/03-cli.md).

### `authz:export`

```sh
spinajs authz:export [--ir <path>] [--format openfga] [-o, --out <path>] [--strict]
```

Writes the policy IR that `authz:compile` produced (`--ir`, default `authz.ir.json`) as an OpenFGA model, to stdout or to the `--out` file; missing folders are created. A part of the policy with no exact OpenFGA form is printed as a warning on stderr, and with `--strict` it fails the command.

### `authz:import`

```sh
spinajs authz:import <model> [--format openfga] [-o, --out <path>] [--strict]
```

Reads the OpenFGA model file `<model>` and writes the config fragment `{ "authz": { "rebac": { ... } } }` to `--out` (default `authz.rebac.json`); missing folders are created. A part of the model with no `authz.rebac` form is printed as a warning on stderr. With `--strict` it fails the command and nothing is written.

The options and the mapping of both commands: [OpenFGA](../authz-ir/04-openfga.md).

## Commands of other packages

The packages you install add their own commands, such as `migrate-up` of `@spinajs/orm-cli` or `fs-ls` of `@spinajs/fs`. See [Commands of other packages](09-commands-of-other-packages.md).

## Exit codes

| Command | Exit code 1 when |
| --- | --- |
| `build` | An analyzer error, `CMP007`, `CLI002`, or a warning of the app with `--fail-on-warning` |
| `doctor` | A diagnostic reaches `--fail-on` (default `error`); a warning of an installed package never does |
| `upgrade` | A transform failed on a file |
| `manifest:diff` | `--fail-on breaking` and the diff is breaking or the head lost its policy IR; `--fail-on widening` and, in addition, access widened or could not be compared, or a personal-data declaration was removed or loosened |
| `generate:client` | `--check` finds a missing or stale file, or a zod diagnostic under `--zod-unsupported error` |
| `authz:verify` | A diagnostic reaches `--fail-on` (default `error`); under `--fail-on bounded` an error, a bounded holds (`AZV007`) or an undecided assertion (`AZV003` "not decided", `AZV090`) |

A command that throws (a missing optional package, an unreadable manifest in `manifest:diff` or a generator, `--strict` of `authz:export` and `authz:import`) makes the bin print the message and exit with code `-1`, as does a wrong command line or a run outside an application ([Running the CLI](01-running-the-cli.md#exit-codes)).

## Related

- [Running the CLI](01-running-the-cli.md): how the bin boots, and its exit codes.
- [Commands of other packages](09-commands-of-other-packages.md): the commands other `@spinajs/*` packages add.
- [Gate a CI pipeline on spinajs commands](recipes/08-gate-ci.md): `build`, `doctor`, `manifest:diff` and `generate:client --check` in CI.
