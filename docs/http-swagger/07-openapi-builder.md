# OpenAPI builder

`OpenApiBuilder` turns controllers and their documentation entries into one `IOpenApiDocument`. `SwaggerService` drives it; you can replace it to filter or reshape the document, or use it on its own to build a document from a chosen set of controllers.

## How it works

1. **Constructor** `new OpenApiBuilder(config: ISwaggerConfig)` starts the document:
   - `openapi: '3.0.3'`;
   - `info`: `title` (default `'API Documentation'`), `version` (default `'1.0.0'`), `description`;
   - `servers` from `config.servers`;
   - `components.securitySchemes` from `config.securitySchemes`, and `security` from `config.security`, when set;
   - empty `paths` and `tags`.
2. **`addController(controller, entry)`** documents one controller: its tag, then one operation per route, as described in [Documenting routes](02-documenting-routes.md), [Parameters and request bodies](03-parameters-and-request-bodies.md) and [Policies and access](05-policies-and-access.md), including the answers of the middlewares mounted on each route ([Route middlewares](05-policies-and-access.md#route-middlewares)). It registers components and standard responses as it meets them. It throws `InvalidArgument` for a path argument it cannot bind; routes added before the throw stay in the document.
3. **`build()`** copies the collected tags into `tags` and returns the document. It returns the same object on every call.

`config.basePath` is used without its leading and trailing `/`; `SwaggerService` passes `http.swagger.basePath` followed by `http.controllers.route.prefix`.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `OpenApiBuilder` | class `OpenApiBuilder`, `@NewInstance()`; `SwaggerService.buildSpec()` resolves a new one with `DI.resolve(OpenApiBuilder, [config])` | `OpenApiBuilder` | none | Subclass, override `addController()` and `build()`, and `DI.register(Sub).as(OpenApiBuilder)` before the first build |
| `SchemaProvider` list | `@Autoinject(SchemaProvider)` on `protected SchemaProviders: SchemaProvider[]`, read on use | every `@Injectable(SchemaProvider)` class | see [Named schemas and schema providers](04-named-schemas-and-schema-providers.md#shipped-providers) | Register another provider |
| Schema validator | `@Autoinject()` on `protected Validator: DataValidator`, resolved with the builder | `DataValidator` of `@spinajs/validation`, the app's validator | none | A subclass may set its own. Its `getSchema(id)` answers a `$ref` by `$id` that no schema provider and no `@Schema` class knows (a schema file). |
| `FromBody` handler | `@Autoinject(FromBody)` on `protected BodyArg: FromBody`, read on use | `FromBody` of `@spinajs/http` | your handler | `DI.register(X).as(FromBody)`. Its `readsValue(param)` decides whether the only `@Body()` argument is documented as one field or as the whole body, the same decision the request makes. |
| `TabularRenderer` list | `@Autoinject(TabularRenderer)` on `protected Renderers: TabularRenderer[]`, resolved with the builder | every `@Injectable(TabularRenderer)` class; none is shipped with this package | see [Tabular renderers](../templates/10-tabular-renderers.md) | Register another renderer: its `MediaType` is documented on every route with `@ExportRequest()` that offers it |
| Route-arg type registry | not a DI service: a module-level map filled by `registerOpenApiParamType()` at import, read per argument on every build | `RequestStreamArg` and `ContentDigestArg` of `@spinajs/http`; `KeysetQueryRouteArg`, `AggregateModelRouteArg` and `IncludeModelRouteArg` of `@spinajs/orm-http` | your registrations | `registerOpenApiParamType(type, describe)`; a later call for a type replaces it. See [Custom route-arg types](03-parameters-and-request-bodies.md#custom-route-arg-types). |

The constructor takes the config as its only argument. `addController()` and `build()` are the only public methods. A subclass also sees the protected `SchemaProviders`, `BodyArg`, `Renderers`, `Log` (the `http-swagger` logger) and `Validator` fields, `singleBodySchema()` (the schema of the only `@Body()` argument), `convertJsonSchema(schema, kind)` (one JSON schema to its OpenAPI form, which every schema in the document goes through) and `expandNamedSchemas(schema, kind)` (named types to component `$ref`s); everything else is private, so a subclass shapes the document through these.

### `OpenApiBuilder`: custom implementation

Replace the builder to leave out whole controllers, rename or sort tags, or add vendor extensions to every operation. Decorate the subclass `@NewInstance()` as well, so each `buildSpec()` gets a fresh builder with the current config instead of the instance from the first build.

```ts sample
import { ClassInfo, DI, NewInstance } from '@spinajs/di';
import { BaseController } from '@spinajs/http';
import { IOpenApiDocument, ISwaggerCacheEntry, OpenApiBuilder } from '@spinajs/http-swagger';

/** Leaves out controllers tagged Internal and sorts what is left. */
@NewInstance()
export class PublicApiBuilder extends OpenApiBuilder {
  public addController(controller: ClassInfo<BaseController>, entry: ISwaggerCacheEntry): void {
    if (entry.classTags?.includes('Internal')) {
      return;
    }

    super.addController(controller, entry);
  }

  public build(): IOpenApiDocument {
    const document = super.build();

    document.tags = [...(document.tags ?? [])].sort((a, b) => a.name.localeCompare(b.name));
    document.paths = Object.fromEntries(Object.entries(document.paths).sort(([a], [b]) => a.localeCompare(b)));

    for (const item of Object.values(document.paths)) {
      for (const operation of Object.values(item)) {
        operation.summary ??= operation.operationId;
      }
    }

    return document;
  }
}

// Before the first GET /docs/swagger.json.
DI.register(PublicApiBuilder).as(OpenApiBuilder);
```

## Important behaviour

- A replacement resolved as a singleton is cached on the first build. A later build after `SwaggerService.invalidate()` adds to the old document and ignores the new config.
- A second route with the same documented path and method overwrites the first in `paths`.
- `addController()` returns without doing anything for a controller with no runtime `Descriptor`.
- The builder writes into schema objects it receives from schema providers while it expands them.
- Named types resolve only through `SchemaProvider`s registered in DI. `@Autoinject` fills `SchemaProviders`, `BodyArg`, `Renderers` and `Validator` only when DI resolves the builder: create it with `await DI.resolve(OpenApiBuilder, [config])`, or set the fields yourself after `new`. A builder made with `new` and nothing set throws a `TypeError` on the first named type, the first `$ref` to another schema's `$id`, the first route with one `@Body()` argument, or the first route with `@ExportRequest()`. A missing `Validator` does not throw: a `$ref` by `$id` that only a schema file answers is dropped, and its sibling keywords stay.
- Middleware answers and request headers (the `429` of `@RateLimit`, `X-RateLimit-*`, `x-rate-limit`, the `Idempotency-Key` parameter and answers of `@Idempotent`) are read from `controller.instance.MountedMiddlewares(method)`: the middlewares mounted when the app registered the routes. A controller instance whose routes were never mounted, or that is no `BaseController`, documents none. Only the `x-` keys of a middleware's `extensions` reach the operation. A middleware whose `documentation()` throws is skipped with a warning naming it and the route; the other middlewares are still documented.
- In manifest mode (`system.manifest.mode` `prefer` or `require`, with a valid manifest) `SwaggerService` serves `manifestToOpenApi()` of `@spinajs/openapi` instead of this builder. The manifest holds no runtime middleware, so that document has no middleware answers: no `429` of `@RateLimit`, no `X-RateLimit-*` headers, no `x-rate-limit`. Document such an answer with `@response` if the manifest document needs it. That document does not read `@produces` either ([Other media types](02-documenting-routes.md#other-media-types)). What the manifest records is the exception: that document carries the `Idempotency-Key` parameter and answers of `@Idempotent` ([API documents](../http/26-idempotency.md#api-documents)), the paging headers of `@Paged()` and the export types of `@ExportRequest()` ([Paged lists and exports](../openapi/02-how-the-manifest-maps.md#paged-lists-and-exports)).
- A response may carry `headers` (`IOpenApiResponse.headers`: `{ description?, schema }` by name).

## Best practices

- Filter in `addController()` rather than in `build()`: a skipped controller registers no components, so the document carries no unused schemas.
- Keep `operationId` stable. Client generators use it for method names, and it is derived from class and method names.

## Examples

### Build a partner document from selected controllers

```ts sample
import { writeFile } from 'fs/promises';
import { DI } from '@spinajs/di';
import { Controllers } from '@spinajs/http';
import { OpenApiBuilder, SwaggerDocCache } from '@spinajs/http-swagger';

const PARTNER_CONTROLLERS = new Set(['InvoiceController', 'PaymentController']);

// Run after the app booted (configuration, file systems, controllers).
export async function exportPartnerSpec(file: string) {
  const controllers = await DI.resolve(Controllers);
  const docCache = await DI.resolve(SwaggerDocCache);

  const builder = await DI.resolve(OpenApiBuilder, [
    {
      enabled: true,
      title: 'Billing API for partners',
      version: '2.3.0',
      basePath: 'api',
      servers: [{ url: 'https://partners.example.com' }],
    },
  ]);

  for (const controller of await controllers.Controllers) {
    if (PARTNER_CONTROLLERS.has(controller.name)) {
      builder.addController(controller, await docCache.getCache(controller));
    }
  }

  await writeFile(file, JSON.stringify(builder.build(), null, 2), 'utf8');
}
```

## Related

- [Swagger service](06-swagger-service.md): when and how the builder is resolved.
- [Named schemas and schema providers](04-named-schemas-and-schema-providers.md): the providers the builder asks.
- [Documentation cache](08-documentation-cache.md): the `ISwaggerCacheEntry` that `addController()` reads.
- [Lifetimes](../di/04-lifetimes.md): `@NewInstance()` and the default singleton.
