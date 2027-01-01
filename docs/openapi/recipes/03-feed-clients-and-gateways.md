# Feed the document to clients, gateways and Swagger UI

Write the document from your own script with `manifestToOpenApi()`, so it carries the security schemes and servers your consumers need, then hand it to a client generator, an API gateway, a review script or the app's own Swagger UI. The CLI cannot add security schemes; the function can.

## When to use

- A client generator or an API gateway needs to know that routes take a bearer token or an API key.
- One build should give a document per environment (servers, a gateway path).
- You want to check the API surface in code: which routes are open, which permission each route needs.
- The running app should serve the same OpenAPI 3.1 content in Swagger UI.

## What you need

- Packages: `@spinajs/openapi`, `@spinajs/manifest`
- A manifest written by `spinajs build` ([Generate an OpenAPI 3.1 file from your build](01-generate-the-document.md))

## Steps

1. Write a script, `scripts/openapi.ts`, that reads the manifest and writes the document. `title` and `version` are required. The first entry of `securitySchemes` becomes the document-wide `security`; pass `security` to say something else, here "a bearer token or an API key". Operations of `@AllowAnonymous` routes, and of `@Public` routes without `@Access` and without a `@security` tag, keep `security: []`.

```ts sample
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { readManifest } from '@spinajs/manifest';
import { manifestToOpenApi } from '@spinajs/openapi';

async function writeOpenApi(manifestPath: string, outPath: string): Promise<void> {
  const manifest = await readManifest(manifestPath);
  const doc = manifestToOpenApi(manifest, {
    title: 'Notes API',
    version: process.env.npm_package_version ?? '0.0.0',
    servers: [
      { url: 'https://api.example.com', description: 'Production' },
      { url: 'http://localhost:4557', description: 'Local' },
    ],
    securitySchemes: {
      bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      apiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
    },
    security: [{ bearer: [] }, { apiKey: [] }],
    routePrefix: 'api',
  });

  const out = resolve(outPath);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(doc, null, 2));
}

void writeOpenApi('app.manifest.json', 'docs/openapi.json');
```

2. Run it after `spinajs build`, with the TypeScript runner your project uses, or compile it with the app and run the JavaScript file.

```bash
npm run build
npx spinajs build
npx tsx scripts/openapi.ts
```

3. Hand the file to its consumers. Any tool that reads OpenAPI 3.1 can take it: a client generator, a mock server, an API gateway import, a documentation site. The operation ids (`Notes_read`) are stable as long as the controller and handler names are, so generated method names do not move between releases.

4. Check the API surface in code. The document marks every operation with the access it needs: `security: []` for an open route, `x-authz-permission` and `x-authz-resource` for an `@Access` route. This script lists the open routes and the permission of every guarded one, for a review or a gateway rule:

```ts sample
import { readManifest } from '@spinajs/manifest';
import { manifestToOpenApi } from '@spinajs/openapi';

interface AccessInfo {
  security?: unknown[];
  'x-authz-permission'?: string[];
}

async function printAccess(manifestPath: string): Promise<void> {
  const doc = manifestToOpenApi(await readManifest(manifestPath), { title: 'Notes API', version: '1.0.0' });
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const method of ['get', 'put', 'post', 'delete', 'patch', 'head'] as const) {
      const operation = item?.[method] as AccessInfo | undefined;
      if (!operation) continue;
      const permissions = operation['x-authz-permission'];
      const access = operation.security?.length === 0 ? 'open' : permissions ? permissions.join(', ') || '(unread)' : 'document security';
      console.log(`${method.toUpperCase()} ${path}: ${access}`);
    }
  }
}

void printAccess('app.manifest.json');
```

```text
GET /notes: open
POST /notes: note:create
GET /notes/{id}: note:read
DELETE /notes/{id}: note:delete
```

The output is for the `NotesController` of [Describe schemas and responses with types and JSDoc](02-describe-schemas-and-responses.md). `(unread)` stands for an `@Access` whose permissions the build could not read (a spread of a value it cannot follow): the guard still runs.

## How it works

`manifestToOpenApi(manifest, options)` is a pure function: it reads nothing from disk, needs no DI container and returns the same document for the same input. It drops manifest entries that only a registration mounts (except a subclass that replaces a loaded controller), builds the paths and the component schemas, puts `securitySchemes` under `components.securitySchemes`, and checks that every `$ref` resolves before it returns. `info.x-spinajs-manifest-hash` ties the document to the manifest it came from. All options are listed in [Library use](../01-generate-a-document.md#library-use).

## Variations

- **Serve it in Swagger UI.** Install `@spinajs/http-swagger` and set `system.manifest.mode` to `prefer` or `require`. `SwaggerService` then builds `/docs/swagger.json` with `manifestToOpenApi()` from the manifest the app booted with, taking `title`, `version`, `servers`, `securitySchemes`, `security` and `basePath` from `http.swagger`, and leaves out the `x-spinajs-*` fields. In `prefer` a missing or stale manifest falls back to the JSDoc builder, which writes OpenAPI 3.0.3. See [Spec and UI endpoints](../../http-swagger/01-spec-and-ui-endpoints.md#configuration) and [Runtime modes](../../manifest/04-runtime-modes.md).
- **Your own error body.** `errorSchemaId` and `errorSchema` name and describe the `application/problem+json` schema every error answer points to, for an app that answers errors in another shape. A manifest that already holds the schema `spinajs/http/ProblemDetails` uses it.
- **One document per gateway.** Call the function once per target with its own `servers` and `basePath`; `basePath` is put in front of every path as written.
- **A typed TypeScript client.** `@spinajs/client` generates one from the same manifest, without going through OpenAPI ([`@spinajs/client`](../../client/README.md)).

## Pitfalls

- **Tools that read only OpenAPI 3.0.** The document is `openapi: 3.1.0`: JSON Schema 2020-12 keywords, `prefixItems` for tuples. A tool limited to 3.0 rejects it or misreads parts.
- **Vendor extensions are hints.** `x-authz-*` and `x-spina-fields` say what the server enforces; a gateway or generator that does not know them ignores them. Enforcement stays in the app.
- **The CLI and the script disagree.** Two ways of writing one file give two different files. Pick one, and give the script the `routePrefix` the app runs with: unlike the CLI, the function does not read the configuration.
- **A route left out.** A route that only a registration mounts (except on a subclass that replaces a loaded controller) is not in the manifest's published view, so it is not documented. See [Generate an OpenAPI 3.1 file from your build](01-generate-the-document.md#pitfalls).

## See also

- [Generate a document: library use](../01-generate-a-document.md#library-use)
- [Policies and access in Swagger](../../http-swagger/05-policies-and-access.md)
- [Check the document in CI](04-check-the-document-in-ci.md)
