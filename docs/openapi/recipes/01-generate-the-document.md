# Generate an OpenAPI 3.1 file from your build

Write `openapi.json` for your HTTP API without starting the app: `spinajs build` records the controllers, routes and TypeScript types in `app.manifest.json`, and `spinajs generate:openapi` turns that manifest into an OpenAPI 3.1 document. The same code always gives the same file, so you can commit it, review it and diff it.

## When to use

- A frontend team, a partner or a client generator needs the API description as a file.
- You want the document in the repository next to the code, so a pull request shows how the API changed.
- The document must exist before the app runs anywhere: in CI, in a release artifact, in an API gateway.

Pick the package by where the document has to come from:

| You need | Use |
| --- | --- |
| The document and Swagger UI served by the running app | [`@spinajs/http-swagger`](../../http-swagger/README.md) |
| An `openapi.json` file written at build time, without booting the app, for a repository, a CI diff or a client generator | `@spinajs/openapi` (this package): `spinajs build`, then `spinajs generate:openapi` |
| Both: the UI in the app and the build-time OpenAPI 3.1 content | `@spinajs/http-swagger` with `system.manifest.mode` `prefer` or `require`: `/docs/swagger.json` then serves the `@spinajs/openapi` document built from `app.manifest.json` ([Feed the document to clients, gateways and Swagger UI](03-feed-clients-and-gateways.md#variations)) |

## What you need

- Packages: `@spinajs/openapi`, `@spinajs/cli`, `@spinajs/compiler` (dev dependencies)
- An app with `@spinajs/http` controllers, compiled with its own build (`npm run build`): `spinajs build` reads the compiled app, not `src/`.

## Steps

1. Install the generator and the two packages the commands come from. `@spinajs/openapi` is an optional peer of `@spinajs/cli`; without it `generate:openapi` fails with `install @spinajs/openapi to use generate:openapi`.

```bash
npm install --save-dev @spinajs/openapi @spinajs/cli @spinajs/compiler
```

2. Compile the app and write its manifest. Run every command from the app's folder, the one with `tsconfig.json`.

```bash
npm run build
npx spinajs build
# writes app.manifest.json
```

3. Generate the document. `--title` defaults to the app name and `--doc-version` to `1.0.0`; `--server-url` adds one entry to `servers`. Missing folders of `--out` are created.

```bash
npx spinajs generate:openapi --title "Notes API" --doc-version 1.4.0 --server-url https://api.example.com --out docs/openapi.json
# OpenAPI document written to <absolute path>/docs/openapi.json
```

4. Keep the flags in one npm script, so you, your colleagues and CI always write the same file.

```json
{
  "scripts": {
    "openapi": "npm run build && spinajs build && spinajs generate:openapi --title \"Notes API\" --doc-version 1.4.0 --server-url https://api.example.com --out docs/openapi.json"
  }
}
```

5. Read the result. Each route is one operation with its parameters, its success schema and the error answers it can give. This excerpt is from the committed snapshot of the compiler's `app-basic` fixture, `packages/openapi/test/__snapshots__/app-basic.openapi.json`, folded to fewer lines, with the `400`, `401` and `403` answers and `x-authz-resource` left out:

```json
{
  "openapi": "3.1.0",
  "info": { "title": "app-basic", "version": "1.0.0", "x-spinajs-manifest-hash": "2aa41def89c2355f1d27cdbba0cfd74507ee88315c67b172bbd2c23e47c20795" },
  "servers": [{ "url": "http://localhost:4557" }],
  "paths": {
    "/users/{id}": {
      "get": {
        "operationId": "Users_get",
        "tags": ["Users"],
        "parameters": [{ "name": "id", "in": "path", "required": true, "schema": { "type": "number" } }],
        "responses": {
          "200": { "description": "Successful response", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/UserDto" } } } },
          "404": { "description": "Not found", "content": { "application/problem+json": { "schema": { "$ref": "#/components/schemas/ProblemDetails" } } } }
        },
        "x-authz-permission": ["user:read"]
      }
    }
  }
}
```

## How it works

`generate:openapi` reads the manifest with `readManifest()` and passes it to `manifestToOpenApi()`, a pure function: no DI, no file system, no running app. It sees only what `spinajs build` recorded.

- **Paths** are the paths the router answers: `@BasePath('users')` plus `@Get(':id')` is `/users/{id}`. A route decorator without a path uses the handler name (`@Get()` on `list()` is `/users/list`). The command applies `http.controllers.route.prefix` from the app's configuration, as the router does.
- **Operation ids** are the controller name without `Controller`, then the handler: `Users_get`. Without a `@tags` JSDoc tag the operation is tagged with the controller name.
- **Schemas** come from the TypeScript types the build derived: `Promise<Ok<UserDto>>` documents a `200` whose schema is `#/components/schemas/UserDto`. [Describe schemas and responses with types and JSDoc](02-describe-schemas-and-responses.md) shows what else lands in the document.
- **Determinism.** `info.x-spinajs-manifest-hash` is the hash of the manifest. One manifest always gives one byte-equal document; every `$ref` is checked before the document is returned.

The mapping tables are in [How the manifest maps to the document](../02-how-the-manifest-maps.md).

## Variations

- **Behind a proxy.** `--base-path /notes-api` puts a literal prefix in front of every path, for a gateway that mounts the app under its own path.
- **Independent of the environment.** `--route-prefix api` sets the router prefix explicitly instead of reading `http.controllers.route.prefix` from the configuration of the machine that runs the command.
- **Another manifest.** `spinajs build --out build/app.manifest.json` and `generate:openapi --manifest build/app.manifest.json` keep the build products out of the app root.
- **Apps without ETags.** The command reads `http.etag` of the configuration. With `false` no `ETag` header and no `304` are documented on cached routes.

## Pitfalls

- **Generating from a stale build.** `spinajs build` reads the compiled app. Run `npm run build` first, or the document describes yesterday's code.
- **No security schemes from the CLI.** The command passes none, so the document has no `components.securitySchemes` and no document-wide `security`. Call `manifestToOpenApi()` from a script to add them: [Feed the document to clients, gateways and Swagger UI](03-feed-clients-and-gateways.md).
- **No files on export routes.** The command does not know the formats of the app, so a bare `@ExportRequest()` adds nothing. Name them: `@ExportRequest({ types: ['text/csv'] })` ([Paged lists and exports](../02-how-the-manifest-maps.md#paged-lists-and-exports)).
- **`--version` is not the document version.** It belongs to the root command. Use `--doc-version`.
- **`duplicate operation GET /...`.** Two routes with one method and path stop the generator; the message names both operation ids. Usually a base controller and its replacement registered conditionally. Register the override with `DI.register(Sub).as(Base)` at module top level ([Paths and operations](../02-how-the-manifest-maps.md#paths-and-operations)).
- **A route that is missing.** A controller that only a registration mounts (a manifest entry with `mountedBy`) is left out, because nothing static says the registration runs. Put the controller in a `system.dirs.controllers` folder. The exception is a subclass that [replaces a loaded controller](../02-how-the-manifest-maps.md#paths-and-operations).

## See also

- [Generate a document](../01-generate-a-document.md): every option of the command and the function.
- [How the manifest maps to the document](../02-how-the-manifest-maps.md): the full mapping.
- [Command reference: `generate:openapi`](../../cli/08-command-reference.md#generateopenapi)
- [Spec and UI endpoints](../../http-swagger/01-spec-and-ui-endpoints.md): the runtime document and Swagger UI.
- [Check the document in CI](04-check-the-document-in-ci.md)
