# Publish the admin routes in your OpenAPI document

A frontend team building an admin UI needs the request bodies, query parameters and answers of the admin routes in the app's OpenAPI document. `@spinajs/http-swagger` documents most of them from the controller; `describeAuthzAdminDocument` adds the rest, from the same schemas the routes validate against.

## When to use

- The admin UI is built against `/docs/swagger.json`, or a client is generated from it.
- The routes moved to another base path, or your own model adds command kinds to `POST /authz/commands`.

## What you need

- Packages: `@spinajs/authz-http-admin`, `@spinajs/http-swagger`.
- The OpenAPI document served by http-swagger ([Spec and UI endpoints](../../http-swagger/01-spec-and-ui-endpoints.md)).

## Steps

1. Subclass `SwaggerService` and pass the built document through `describeAuthzAdminDocument`.
2. Give it the configured base path and the schemas `AuthzAdminSchemaProvider` builds from every registered command source.
3. Register the subclass as `SwaggerService` before the first request reaches `/docs`.

```ts sample
import { Config } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { IOpenApiDocument, SwaggerService } from '@spinajs/http-swagger';
import { AuthzAdminSchemaProvider, describeAuthzAdminDocument } from '@spinajs/authz-http-admin';

export class AppSwaggerService extends SwaggerService {
  @Config('authz.http.admin.basePath', { defaultValue: 'authz' })
  protected AdminBasePath: string;

  public async buildSpec(): Promise<IOpenApiDocument> {
    const schemas = (await DI.resolve(AuthzAdminSchemaProvider)).schemas();
    return describeAuthzAdminDocument(await super.buildSpec(), this.AdminBasePath, schemas);
  }
}

DI.register(AppSwaggerService).as(SwaggerService);
```

4. Check the result: the batch route now has a body that lists every command kind, and the list routes have their query parameters.

```ts sample
interface OpenApiDocument {
  paths: Record<string, Record<string, { parameters?: { name: string; in: string }[]; requestBody?: unknown }>>;
  components?: { schemas?: Record<string, unknown> };
}

export async function checkAdminDocument(baseUrl: string): Promise<void> {
  const doc = (await (await fetch(`${baseUrl}/docs/swagger.json`)).json()) as OpenApiDocument;
  const path = (suffix: string) => Object.keys(doc.paths).find((p) => p.endsWith(suffix));

  const commands = path('/authz/commands');
  if (!commands || !doc.paths[commands].post?.requestBody) throw new Error('POST /authz/commands has no body');

  const assignments = path('/authz/assignments');
  const query = assignments ? (doc.paths[assignments].get?.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name) : [];
  if (!query.includes('after')) throw new Error(`GET /authz/assignments query parameters: ${query.join(', ')}`);

  if (!doc.components?.schemas?.AuthzAdminError) throw new Error('AuthzAdminError schema is missing');
}
```

## How it works

| Part of the document | Comes from |
| --- | --- |
| Operations, summaries, descriptions, the `Authz admin` tag | The JSDoc of `AuthzAdminController`, read by http-swagger. |
| Single-command bodies (`AuthzAssignmentGrant`, `AuthzLinkPatch`, ...) and path parameters | The `@Body()` DTOs and `@Param()` schemas, read by http-swagger. |
| `AuthzAdminResults`, `AuthzAdminError` | `AuthzAdminSchemaProvider`, which resolves the names in the `@response` tags. |
| The array and the paging headers of the list routes | The `@response` tags and `@Paged()`, read by http-swagger. |
| The body of `POST /authz/commands`, the scope attribute bodies, every query parameter | `describeAuthzAdminDocument`. |

- `describeAuthzAdminDocument(doc, basePath, schemas)` reads the controller's route table and finds each operation by method and path suffix, so the app's route prefix does not matter. `basePath` must equal `authz.http.admin.basePath` when it is set.
- Without the third argument the batch body lists only the built-in command kinds. `AuthzAdminSchemaProvider.schemas()` builds `AuthzAdminBatch` from every registered `AuthzCommandSchemaSource`, the same source the route validates against.
- It changes the document in place and returns it. `getSpec()` caches what `buildSpec()` returned.
- The description of `AuthzAdminError` lists every error code with its status: the codes the [members screen](02-manage-members-from-an-admin-screen.md) maps to messages.

Details: [OpenAPI documentation](../06-openapi-documentation.md).

## Variations

- **Commands of your own model.** A model that adds a command kind to `AuthzCommandMap` registers an `AuthzCommandSchemaSource` for it. `POST /authz/commands` then accepts the kind, and the document above lists it, with no other change. The kind's handler is the model's `AuthzWriteHandler` ([Writing a model with admin commands](../../authz/10-authz-admin.md#writing-a-model-with-admin-commands)).

```ts
import { Injectable } from '@spinajs/di';
import { AuthzCommandSchemaSource } from '@spinajs/authz-http-admin';

@Injectable(AuthzCommandSchemaSource)
export class QuotaCommandSchemas extends AuthzCommandSchemaSource {
  schemas(): Readonly<Record<string, object>> {
    return {
      'quota.set': {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'scope', 'limit'],
        properties: { kind: { type: 'string', enum: ['quota.set'] }, scope: { type: 'object' }, limit: { type: 'integer' } },
      },
    };
  }
}
```

- **Your own admin routes.** A controller built with the exported helpers (`AdminQuery`, `AdminBody`, `resultsStatus`, ...) is documented by http-swagger like any other ([Custom admin routes](../07-custom-admin-routes.md)).

## Pitfalls

- **A moved base path.** Operations are matched by path suffix, so `internal/authz` still matches the default `authz`, but `admin/access` does not: the bodies and query parameters then stay missing, without an error. Read the key, as above.
- **A command kind without a schema.** `POST /authz/commands` refuses a kind no `AuthzCommandSchemaSource` describes (`400 invalid_batch` on `commands.<n>.kind`), even when its handler is registered. Close each schema with `additionalProperties: false`: the route does not coerce types.
- **Two sources for one kind** fail with `AuthzConfigError` when the registry merges them.

## See also

- [OpenAPI documentation](../06-openapi-documentation.md)
- [Swagger service](../../http-swagger/06-swagger-service.md) in http-swagger
- [Named schemas and schema providers](../../http-swagger/04-named-schemas-and-schema-providers.md) in http-swagger
- [Admin routes](../01-admin-routes.md)
