# The generator

The generator turns `app.manifest.json`, which `spinajs build` writes, into TypeScript source: `client.ts` and the companion files you ask for. Run it with `spinajs generate:client`, or call `generateClientFiles` from a script. Output depends on the manifest and the options only, so the files can be committed and checked in CI.

## Run it

```sh
spinajs build
spinajs generate:client --out src/generated/client.ts --hooks react-query --zod
```

The command needs `@spinajs/client` next to `@spinajs/cli`. Every flag is in the [command reference](../cli/08-command-reference.md#generateclient). From a script:

```ts sample
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generateClientFiles } from '@spinajs/client';
import { readManifest } from '@spinajs/manifest';

export async function writeClient(outDir: string): Promise<void> {
  const files = await generateClientFiles({ manifest: await readManifest('app.manifest.json'), hooks: ['react-query'], zod: true, models: true });
  await mkdir(outDir, { recursive: true });
  for (const file of files) {
    for (const d of file.diagnostics ?? []) console.warn(`${file.path}: ${d.code} ${d.schema}#${d.pointer}: ${d.message}`);
    await writeFile(join(outDir, file.path), file.contents);
  }
}
```

`generateClientFiles` writes nothing itself. It resolves to `GeneratedFile[]`: `path` relative to the client file, `contents`, `environment` and, for zod, mocks and MSW, `diagnostics`. A `client` file starts with `'use client'`; a `server-safe` file imports neither React nor a `client` file.

## Options and files

`GenerateClientFilesOptions`, the flag of `generate:client` that sets each, and what it writes:

| Option | Flag | Default | Effect |
| --- | --- | --- | --- |
| `manifest` | `--manifest` (a path) | required | the parsed manifest |
| none | none | | `client.ts`: DTO types, `AppClient`, `createAppClient`, socket contracts |
| `models` | `--models` | off | adds model types and conversions to `client.ts` ([Client models](models.md)) |
| `hooks` | `--hooks react-query,swr` | none | `client.keys.ts`, `client.react.ts`; `client.queries.ts` and `client.react-query.ts` for `react-query`; `client.swr.ts` for `swr` ([Hooks](hooks.md)) |
| `keyPrefix` | `--key-prefix` | `spinajs` | first element of every query key and cache tag |
| `socketHooks` | `--socket-hooks` | off | `client.socket.ts`, and `client.socket-swr.ts` with `swr`; needs `hooks` ([Sockets](sockets.md)) |
| `includeSocket` | `--no-socket` | on when the manifest has socket controllers | `false` leaves the contracts out |
| `zod` | `--zod`, `--zod-mini`, `--zod-replies`, `--zod-unsupported` | off | `client.zod.ts`; `true` or `ZodOptions` (`mini`, `replies`, `unsupported: 'warn' \| 'error'`) ([zod schemas](zod.md)) |
| `server` | `--server` | off | `client.server.ts` ([Server rendering](ssr.md)) |
| `next` | `--next` | off | `client.next.ts`, with `client.server.ts` and `client.keys.ts` |
| `mocks` | `--mocks` | off | `client.mocks.ts` ([Mocks](mocks.md)) |
| `msw` | `--msw` | off | `client.msw.ts`; needs `mocks` |
| `moduleName` | `--module` | `@spinajs/client/runtime` | what `client.ts` and most companions import the runtime from. The mocks and zod files always import `@spinajs/client/mocks` and `@spinajs/client/formats` |
| `basename` | name of `--out` | `client` | file name without extension: `api` gives `api.ts`, `api.keys.ts` |
| `fileExtension` | extension of `--out` | `.ts` | `.ts` or `.mts` |
| `importExtension` | `--import-extension` | `js` | how the files import each other (below) |

`generateClient({ manifest, moduleName?, includeSocket? })` resolves to the text of `client.ts` alone.

A companion file checks at compile time that its `client.ts` came from the same manifest. When you drop a flag, delete the file it wrote: it no longer compiles after the next change of the manifest, and `--check` does not report it.

### Import extension

| Value | Files import | Use it for |
| --- | --- | --- |
| `js` | `./client.js` | Node ESM and `tsc` with `moduleResolution: nodenext` |
| `ts` | `./client.ts` | `allowImportingTsExtensions` |
| `none` | `./client` | a bundler that does not map `.js` to `.ts`, such as Turbopack in Next.js |

`none` with `.mts` files is refused, because TypeScript does not resolve an extensionless import to `.mts`.

## What `client.ts` holds

- **DTO types.** One `interface` or `type` per named schema the routes reach. The name is the last part of the schema id in PascalCase. When two schemas share it, both get a name made of the whole id. A type the build could not derive is an open object or `unknown`.
- **One interface per controller**, `UsersClient`, and `AppClient` that keys them by class name without `Controller`, first letter lower-case: `client.users`.
- **`createAppClient(options)`** and the route table behind it.
- **Socket contracts**, `chatContract`. They import `@spinajs/http-socket-common`, so install it, or pass `--no-socket`.

How routes become methods:

- A method takes one argument per route parameter the client sends, in the controller's order and with its name and type. Arguments the server fills in itself (`@FromDI()`, `@Req()`, `@Ip()`, ...) are left out. An optional argument before a required one is typed `T | undefined`.
- Arguments are positional. Swapping two controller parameters of one type swaps them at every call site after the next run, without a compile error.
- A path argument is required even when the controller parameter is optional, because the URL cannot be built without it. An optional group (`{/:id}`) makes its arguments optional. A placeholder no parameter reads still takes an argument, `string | number`, or `string[]` for a wildcard.
- The path is the manifest's `fullPath`: a bare `@Get()` on `list()` under `@BasePath('users')` is `/users/list`. `http.controllers.route.prefix` is not part of it, so put a configured prefix into `baseUrl`.
- Routes a controller inherits are methods of its client, with its path and the types it binds.
- Left out are controllers replaced with an unconditional `DI.register(Sub).as(Base)`, because the server mounts only the subclass, and controllers that only a registration mounts (`mountedBy` in the manifest), because nothing static says that it runs.

## Errors

Generation fails, and writes nothing, on:

| Message says | Cause and remedy |
| --- | --- |
| `has no wire binding` | the manifest came from an older compiler: run `spinajs build` again |
| `uses path syntax the client does not support` | a path Express 5 refuses as well: `:id(\d+)`, `?`, `+` |
| `sends body argument(s) ... next to multipart argument(s)` | the handler would get `null` for the body: read the value with `@FormField()` |
| `would replace appKeys.all`, `would both be useX` | a controller or handler named `all`, or two hooks with one name: rename, or generate without hooks |
| `msw needs mocks`, `socketHooks needs hooks`, `unknown hooks target` | an option without the one it needs |

`GeneratorDiagnostic` reports what a file cannot reproduce of the server's validation: `code`, `severity`, `schema` (manifest schema id), `pointer` (JSON pointer into it) and `message`. Codes: `ZOD001` to `ZOD005` in [zod schemas](zod.md#what-cannot-be-mapped), `MOCK001` in [Mocks](mocks.md#mock001), `MSW001` in [MSW paths](mocks.md#paths). They are warnings; `zod: { unsupported: 'error' }` marks the zod ones `error`. The severity stops the command, not `generateClientFiles`: a script has to look at it.

## Building blocks

For a script that needs one part, or writes a file of its own from the same data:

| Export | What it does |
| --- | --- |
| `buildClientModel(manifest, options?)` | the manifest as the generator sees it: `ClientModel` with `controllers`, `sockets` and `manifestHash` |
| `emitZod(model, options, clientModule)`, `emitMocks(model, clientModule)`, `emitMsw(model, clientModule, mocksModule)` | the contents of one file, as `{ contents, diagnostics }`. The module arguments are import specifiers, such as `./client.js` |
| `mswPaths(path)` | the MSW paths of one Express 5 path |
| `GENERATOR_TARGETS`, `requestedTargets(options)` | the known targets, and those that a set of options asks for |

A `ControllerModel` has `key` (`users`), `base` (`Users`), `entry` (the manifest entry) and `routes`. A `RouteModel` has `name`, `method`, `fullPath`, `returns` (the TypeScript of the reply), `args` (`name`, `type`, `required`, `wire`), `pagination` and `kind`: `query` for GET, `none` for HEAD and file routes, `mutation` for the rest. This one lists every call:

```ts sample
import { buildClientModel } from '@spinajs/client';
import { readManifest } from '@spinajs/manifest';

export async function calls(path: string): Promise<string[]> {
  const model = buildClientModel(await readManifest(path), { includeSocket: false });
  return model.controllers.flatMap((c) => c.routes.map((r) => `${c.key}.${r.name}(${r.args.map((a) => a.name).join(', ')}): ${r.returns}`));
}
// 'users.get(id): UserDto', 'users.create(body): UserDto | ValidationProblem', ...
```

The model holds the types the client uses. A new type cannot be added to it: `model.ctx` refuses a schema no route or contract reaches.

The package exports more functions than these pages name, such as `createModelClient`, `createMockClient` and `coerceLocal`. Generated files call them with data that the generator writes. Do not call them yourself.

## In CI

```sh
spinajs build
spinajs generate:client --out src/generated/client.ts --check   # only when the files are committed
tsc --noEmit
```

`--check` writes nothing and exits with code 1 when a file is missing or differs. `tsc` then finds the calls a server change broke. Pass the flags you generate with.

## Related

- [Generate a typed client](recipes/01-generate-a-typed-client.md): the steps from controller to call.
- [Calling the API](calling-the-api.md)
- [Reading a manifest](../manifest/02-reading-a-manifest.md)
