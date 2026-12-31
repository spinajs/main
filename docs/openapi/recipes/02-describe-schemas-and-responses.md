# Describe schemas and responses with types and JSDoc

Get exact request and response schemas, error answers, access rules and caching headers into the generated document without writing any OpenAPI by hand. The TypeScript types of your DTOs become the schemas, JSDoc tags add the words and limits, and the decorators you already put on routes add the rest.

## When to use

- A client generator produces `object` or `any` where your API returns a real shape.
- The document lists only `200` while the route can answer `401`, `404` or `409`.
- Reviewers should see which permission a route needs, which routes are open, and which answers can be cached.

## What you need

- Packages: `@spinajs/openapi`, `@spinajs/http`, `@spinajs/authz-http` for `@Access`, `@spinajs/exceptions`
- `@spinajs/idempotency` installed when you use `@Idempotent` ([Make a create route safe to retry](../../http/recipes/07-make-create-safe-to-retry.md))
- The document generated as in [Generate an OpenAPI 3.1 file from your build](01-generate-the-document.md)

## Steps

1. Declare the request and response shapes as TypeScript types. `spinajs build` derives a JSON Schema from each one: optional properties (`?`) are not `required`, and JSDoc tags on a property add the limits a type cannot say ([DTO constraints with JSDoc tags](../../validation/09-dto-constraints-jsdoc.md)).

2. Declare the return type of every handler as `Promise<Ok<T>>`. The build reads `T` and documents it as the `200` schema. A handler typed `Promise<NoContent<void>>` is documented as `204`.

3. Add JSDoc to the handlers: `@summary`, `@tags`, `@deprecated`, and one `@response <status> <text>` for each error the route answers on purpose. The comment text above the tags becomes the operation's `description`.

4. Keep the decorators that guard and shape the route. The generator reads `@Access`, `@AllowAnonymous`, `@Public`, `@Idempotent` and `@Middleware(CacheControl, ...)` from the manifest.

```ts sample
import { BaseController, BasePath, Body, CacheControl, Conflict, Del, Get, HandleException, Idempotent, Middleware, NoContent, Ok, Param, Post } from '@spinajs/http';
import { Access, AllowAnonymous } from '@spinajs/authz-http';
import { Exception } from '@spinajs/exceptions';

export interface NoteDto {
  id: number;
  /**
   * @minLength 1
   * @maxLength 120
   */
  title: string;
  /** Markdown text of the note */
  body?: string;
  /**
   * @maxItems 10
   * @uniqueItems
   */
  tags: string[];
}

export interface NewNote {
  /**
   * @minLength 1
   * @maxLength 120
   * @example "Shopping list"
   */
  title: string;
  body?: string;
  /** @maxItems 10 */
  tags: string[];
}

export class NoteLocked extends Exception {}

// Declared in the controller's file, so every route of NotesController documents a 409.
@HandleException(NoteLocked)
export class NoteLockedResponse extends Conflict {}

@BasePath('notes')
export class NotesController extends BaseController {
  /**
   * Browsers may keep a note for a minute.
   * @summary Read one note
   * @tags Notes
   * @response 404 No note with this id
   */
  @Get(':id')
  @Access('note:read')
  @Middleware(CacheControl, 60, { private: true, vary: ['Accept-Language'] })
  public async read(@Param() id: number): Promise<Ok<NoteDto>> {
    return new Ok({ id, title: 'Shopping list', tags: [] });
  }

  /**
   * @summary Create a note
   * @tags Notes
   */
  @Post('/')
  @Access('note:create')
  @Idempotent({ required: true })
  public async create(@Body() note: NewNote): Promise<Ok<NoteDto>> {
    return new Ok({ id: 1, ...note });
  }

  /**
   * @summary Delete a note
   * @tags Notes
   * @deprecated
   */
  @Del(':id')
  @Access('note:delete')
  public async remove(@Param() id: number): Promise<NoContent<void>> {
    if (id === 1) throw new NoteLocked(`note ${id} is locked`);
    return new NoContent<void>(null);
  }

  /** @summary Count the notes */
  @Get('/')
  @AllowAnonymous()
  public async stats(): Promise<Ok<{ total: number }>> {
    return new Ok({ total: 1 });
  }
}
```

5. Rebuild and regenerate (`npm run build`, `npx spinajs build`, `npx spinajs generate:openapi`). The document now holds:

| Operation | What the generator wrote, and from what |
| --- | --- |
| `GET /notes/{id}` (`Notes_read`) | `200` with `$ref` to `NoteDto`, whose `title` carries `minLength` and `maxLength`. `400` (the route has a parameter), `401` and `403` (`@Access`), `404` (`@response`), `409` (`NoteLockedResponse`). `x-authz-permission: ['note:read']` and `x-authz-resource: { type: 'note' }`. `Cache-Control` with the example `private, max-age=60`, `Vary: Accept-Language` and `ETag` on the `200`, and a `304` with the same headers |
| `POST /notes` (`Notes_create`) | Request body `NewNote` as `application/json`. `400`, `401`, `403` and `409` as above. A required `Idempotency-Key` header parameter, `422` for a key reused with another request, `Idempotent-Replayed` on the `200`. The `409` stays the one of `NoteLockedResponse`, without `Retry-After` |
| `DELETE /notes/{id}` (`Notes_remove`) | `204`, `deprecated: true`, `400`, `401`, `403`, `409` |
| `GET /notes` (`Notes_stats`) | `200` with the object `{ total: number }` under the component name `NotesController_stats_Response`. `x-authz-anonymous: true` and `security: []`. No `400`, `401` or `403`: the route reads no parameter and is anonymous; the `409` of the file stays |

Every error answer is `application/problem+json` with a `$ref` to `ProblemDetails`, the RFC 9457 body `@spinajs/http` sends ([Error handling](../../http/11-error-handling.md)).

## How it works

`spinajs build` stores per route its path, its parameters with how each one travels (`wire`), the derived schema of the return type, the JSDoc tags, the `@Access` permissions and the route middlewares with their literal arguments. `manifestToOpenApi()` maps each of them:

- **Success.** `void` or `undefined` gives `204`; a `@File` route gives `200` with a binary body; any other type gives `200` with its schema. A named type becomes a component under its own name (`NoteDto`); an inline type gets `<Controller>_<handler>_Response`.
- **Errors.** `@response` tags, then the statuses the route implies: `400` when it reads request parameters, `401` and `403` under a non-anonymous `@Access` (the route's own, else its controller's), and the status of each `@HandleException` response class declared in the controller's source file. The build reads that status from the response class, here `Conflict` (409).
- **Access.** `@AllowAnonymous` gives `x-authz-anonymous: true` and `security: []`; `@Public('reason')` without `@Access` gives `security: []`. These are the same extensions `@spinajs/authz-http` writes into the runtime document.

The full tables are in [How the manifest maps to the document](../02-how-the-manifest-maps.md#responses-and-problemjson), the tags in [Documenting routes](../../http-swagger/02-documenting-routes.md).

## Variations

- **Responses limited by permission.** A route with `@Access(…, { fields })` documents its `200` as an inline copy of the schema: every property optional and marked `x-spina-fields` with the permission, because the server filters the fields per caller.
- **Secrets.** `@Middleware(NoStore)` documents `Cache-Control: no-store` and `Pragma: no-cache` instead of a caching example.
- **Other bodies.** `@FromXml` documents `application/xml`, `@RawBody` and `@RequestStream` a binary body, `@File` and `@Files` a `multipart/form-data` form, and `@QueryField` one query parameter per DTO property ([Parameters and bodies](../02-how-the-manifest-maps.md#parameters-and-bodies)).

## Pitfalls

- **The first comment line is not the summary.** The generator takes `summary` only from `@summary`; the comment text is the `description`. `@spinajs/http-swagger` in JSDoc mode reads the first line as the summary, so write `@summary` when both are used.
- **`@tags` on the class is ignored.** Only the handler's tags are read. Without them the controller name is the tag.
- **`@response` with a type.** The build records only the type's text for `@response 201 {NoteDto} ...`, not a schema, so the generator documents that status like an error: `application/problem+json` with `ProblemDetails`. Give error statuses only.
- **`Created` is documented as `200`.** The success status is always `200` (or `204` for `void`), whichever response class the handler returns.
- **A return type that says nothing.** A handler typed `Promise<Ok<any>>` gets a `200` whose schema accepts anything. `spinajs build` warns about types it emits as `{}` (`SCH001`, `SCH002`).
- **Middleware answers.** The `429` of `@RateLimit` and its `X-RateLimit-*` headers are not in the document; the manifest keeps route middlewares by name and literal arguments only. Add `@response 429 Too many requests` where a client needs it.
- **Arguments read at run time.** `CacheControl` arguments that are not literals in the source (a constant from another module, a config value) leave the `Cache-Control` header without an example.

## See also

- [How the manifest maps to the document](../02-how-the-manifest-maps.md)
- [DTO constraints with JSDoc tags](../../validation/09-dto-constraints-jsdoc.md)
- [Policies](../../http/13-policies.md) and [Route middlewares](../../http/14-route-middlewares.md)
- [Feed the document to clients, gateways and Swagger UI](03-feed-clients-and-gateways.md)
