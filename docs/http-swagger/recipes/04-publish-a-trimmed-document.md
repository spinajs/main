# Publish a trimmed API document and export it

Serve one document per deployment: the release version, the deployment's own URL, and no internal routes. Do it once per build in a `SwaggerService` subclass, so Swagger UI, `/docs/swagger.json` and an exported file for client generators all show the same routes.

## When to use

- The app has admin or internal controllers that must not appear in the published document.
- Every environment must show its own server URL and the release it runs, and the docs must be off unless a deployment opts in.
- A client generator in another repository needs the document as a file.

## What you need

- Packages: `@spinajs/http-swagger`, `@spinajs/di`
- Swagger UI served as in [Serve Swagger UI for your HTTP API](01-serve-swagger-ui.md); internal controllers under a path segment such as `@BasePath('internal/reports')`.

## Steps

1. Subclass `SwaggerService`. `buildSpec()` runs once per build and its result is cached and served, so change the document there. `IsEnabled` decides whether the two docs routes answer at all.

```ts sample
import { DI } from '@spinajs/di';
import { IOpenApiDocument, SwaggerService } from '@spinajs/http-swagger';

export class PublicSwaggerService extends SwaggerService {
  public get IsEnabled(): boolean {
    return super.IsEnabled && process.env.PUBLISH_API_DOCS === 'true';
  }

  public async buildSpec(): Promise<IOpenApiDocument> {
    const spec = await super.buildSpec();

    spec.info.version = process.env.RELEASE_TAG ?? spec.info.version;
    if (process.env.PUBLIC_API_URL) {
      spec.servers = [{ url: process.env.PUBLIC_API_URL, description: 'This deployment' }];
    }

    for (const path of Object.keys(spec.paths)) {
      if (path.includes('/internal/')) {
        delete spec.paths[path];
      }
    }

    const usedTags = new Set(Object.values(spec.paths).flatMap((item) => Object.values(item).flatMap((operation) => operation.tags ?? [])));
    spec.tags = spec.tags?.filter((tag) => usedTags.has(tag.name));

    return spec;
  }
}

// In the app entry, before Controllers is resolved.
DI.register(PublicSwaggerService).as(SwaggerService);
```

2. Export the same document to a file for a client generator. Run it after the app booted (configuration, file systems, controllers), from a script or a [CLI command](../../cli/recipes/01-first-command.md) of the app:

```ts sample
import { writeFile } from 'fs/promises';
import { DI } from '@spinajs/di';
import { SwaggerService } from '@spinajs/http-swagger';

export async function exportOpenApi(file: string) {
  const swagger = await DI.resolve(SwaggerService);
  const spec = await swagger.buildSpec();
  await writeFile(file, JSON.stringify(spec, null, 2), 'utf8');
}
```

3. Check a deployment:

```sh
PUBLISH_API_DOCS=true RELEASE_TAG=2.7.1 PUBLIC_API_URL=https://api.shop.example.com node lib/index.js
curl localhost:3000/api/docs/swagger.json
# "info":{"version":"2.7.1"}, "servers":[{"url":"https://api.shop.example.com"}], no /api/internal/... paths
curl -i localhost:3000/api/docs/swagger.json   # started without PUBLISH_API_DOCS: 404
```

## How it works

- `SwaggerController` injects `SwaggerService` by type with `@Autoinject()`. `DI.register(PublicSwaggerService).as(SwaggerService)` makes that resolve to your subclass, a singleton like the original.
- `getSpec()` calls `buildSpec()` once, and caches what it returns until `invalidate()` runs. A signed-in caller gets that document, anyone else a copy [without access details](../05-policies-and-access.md#who-sees-access-details).
- `buildSpec()` does not read `IsEnabled`, so the export in step 2 works when the docs routes are switched off, and it applies the same trimming.
- The override also covers manifest mode: there `super.buildSpec()` returns the `@spinajs/openapi` document, and the edits apply to it.

Details: [Swagger service](../06-swagger-service.md).

## Variations

- **Leave out whole controllers.** Subclass `OpenApiBuilder`, skip a controller in `addController()` (for example by `entry.classTags`), decorate it `@NewInstance()` and register it with `DI.register(...).as(OpenApiBuilder)`. A skipped controller registers no schemas, so `components.schemas` keeps none of its types ([OpenApiBuilder: custom implementation](../07-openapi-builder.md#openapibuilder-custom-implementation)).
- **A second document next to the full one.** Add a controller under another `@BasePath` that injects `SwaggerService`, copies `specFor('anonymous')` and keeps only the operations for one audience; it shares the cached build ([Docs controller: custom implementation](../01-spec-and-ui-endpoints.md#docs-controller-custom-implementation)). Copy `getSpec()` only where every caller is signed in: it names the permissions of every route.
- **A file without booting the app.** `spinajs build` and `spinajs generate:openapi --out openapi.json` of [`@spinajs/openapi`](../../openapi/README.md) write an OpenAPI 3.1 document from `app.manifest.json`. Commit it and let CI diff it ([A CI recipe](../../manifest/diff-and-ci.md#a-ci-recipe)). The command passes no security schemes.
- **Controllers added at run time.** After `Controllers.add()`, call `invalidate()` on `SwaggerService`; the next request builds the document again ([Swagger service](../06-swagger-service.md#document-a-controller-registered-at-runtime)).

## Pitfalls

- Editing the object `getSpec()` returns changes what later requests get. Change the document in `buildSpec()`, or copy it first.
- Register the subclass before `Controllers` is resolved. `@Autoinject()` fills `SwaggerController` when the controller is created, so a registration made after that is not used by it.
- Deleting paths leaves their schemas in `components.schemas` and their shared responses in `components.responses`. Skip whole controllers in an `OpenApiBuilder` subclass when the schemas must go too.
- An `OpenApiBuilder` subclass is not used in manifest mode, and without `@NewInstance()` it keeps the document of its first build.
- A failed build is not cached: with a broken controller, every request rebuilds and answers 500.

## See also

- [Swagger service](../06-swagger-service.md)
- [OpenAPI builder](../07-openapi-builder.md)
- [Replace a service](../../di/recipes/01-replace-a-service.md)
- [Document how callers authenticate](03-document-authentication.md)
