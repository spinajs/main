# Build create, read, update and delete routes for a model

A controller over an ORM model usually repeats the same code: read the id from the url, load the row, answer 404 when it is missing, build a model from the body. `@FromModel()` and `@AsModel()` do that work as route arguments, so each action receives a loaded or a filled model and keeps to its own logic.

## When to use

- A table needs the usual read, create, change and delete routes.
- You want a missing row to answer 404 with no lookup or `if` in the action.

## What you need

- Packages: `@spinajs/orm-http`, `@spinajs/orm` with a driver (`@spinajs/orm-sqlite` here), `@spinajs/http`, `@spinajs/validation`, `@spinajs/configuration`, `@spinajs/fs`
- A booted ORM and HTTP server: [Map a table to a model and query it](../../orm/recipes/01-model-a-table-and-query-it.md) and [Build a validated JSON API for one resource](../../http/recipes/01-build-a-json-api.md).

## Steps

1. Import `@spinajs/orm-http` once in the app entry, and run the bootstrappers before the first `DI.resolve(Orm)`. When the ORM resolves, `OrmHttpBootstrapper` gives every model its request hydrator. The rest is the entry of the http recipe, with its config file.

```ts sample
import '@spinajs/orm-sqlite';
import '@spinajs/orm-http';
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { Orm } from '@spinajs/orm';
import { Controllers, HttpServer } from '@spinajs/http';

export async function main() {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }

  await DI.resolve(Configuration);
  await DI.resolve(fsService);
  await DI.resolve(Orm);
  await DI.resolve(Controllers);

  const server = await DI.resolve(HttpServer);
  await server.start();
}
```

2. Declare the model, a DTO for partial changes, and the controller.

   - `@FromModel()` reads the url parameter named like the argument (`:article`) and loads the row by primary key.
   - `@AsModel()` builds an unsaved `Article` from the body with `fill()`: keys that are not columns or relations of the model are dropped. The second argument of `@Post` gives the argument a JSON schema, checked before the model is built.
   - `@Guarded()` (from `@spinajs/orm`) keeps `Published` out of `fill()`, so no client can publish through the create or change route.

```ts sample
import { BaseController, BasePath, Body, Created, Del, Get, NoContent, Ok, Patch, Post } from '@spinajs/http';
import { Connection, Guarded, Model, ModelBase, Primary } from '@spinajs/orm';
import { AsModel, FromModel } from '@spinajs/orm-http';
import { Schema } from '@spinajs/validation';

@Connection('default')
@Model('articles')
export class Article extends ModelBase<Article> {
  @Primary()
  public Id: number;

  public Title: string;

  public Body: string;

  @Guarded()
  public Published: boolean;
}

const NEW_ARTICLE = {
  type: 'object',
  properties: {
    Title: { type: 'string', minLength: 1, maxLength: 200 },
    Body: { type: 'string' },
  },
  required: ['Title', 'Body'],
};

@Schema({
  type: 'object',
  properties: {
    Title: { type: 'string', minLength: 1, maxLength: 200 },
    Body: { type: 'string' },
  },
  minProperties: 1,
  additionalProperties: false,
})
export class ArticleChanges {
  public Title?: string;
  public Body?: string;

  constructor(data: Partial<ArticleChanges>) {
    Object.assign(this, data);
  }
}

@BasePath('articles')
export class ArticlesController extends BaseController {
  /** GET /articles/12 */
  @Get(':article')
  public read(@FromModel() article: Article) {
    return new Ok(article.dehydrate());
  }

  /** POST /articles  { "Title": "Release notes", "Body": "..." } */
  @Post('/', { article: NEW_ARTICLE })
  public async create(@AsModel() article: Article) {
    article.Published = false;
    await article.insert();

    return new Created(article.dehydrate(), { Headers: [{ Name: 'Location', Value: `/articles/${article.Id}` }] });
  }

  /** PATCH /articles/12  { "Title": "Release notes 4.0" } */
  @Patch(':article')
  public async change(@FromModel() article: Article, @Body() changes: ArticleChanges) {
    // fill() + an UPDATE of the changed columns only
    await article.update(changes);
    return new Ok(article.dehydrate());
  }

  /** POST /articles/12/publish */
  @Post(':article/publish')
  public async publish(@FromModel() article: Article) {
    article.Published = true;
    await article.update();
    return new Ok(article.dehydrate());
  }

  /** DELETE /articles/12 */
  @Del(':article')
  public async remove(@FromModel() article: Article) {
    await article.destroy();
    return new NoContent(null);
  }
}
```

3. Try it:

```sh
curl -X POST localhost:3000/articles -H 'content-type: application/json' -d '{"Title":"Release notes","Body":"...","Published":true}'
# 201, "Published": false: the guarded key was dropped
curl -X POST localhost:3000/articles -H 'content-type: application/json' -d '{"Title":""}'
# 400: the NEW_ARTICLE schema refuses an empty title and a missing body
curl localhost:3000/articles/999
# 404: OrmNotFoundException from @FromModel, answered by OrmNotFound
curl -X PATCH localhost:3000/articles/1 -H 'content-type: application/json' -d '{}'
# 400: the ArticleChanges schema needs at least one property
```

## How it works

- `@FromModel()` runs `SELECT * ... WHERE <primary key> = :article` and `firstOrThrow(new OrmNotFoundException(...))`. Importing the package maps that exception to a 404 response, so the action never sees a missing row. See [Route arguments](../02-route-args.md#frommodeloptions-1) and [Not-found response](../09-not-found-response.md).
- `@AsModel()` takes the whole body when the route has one `@AsModel()` argument and the body has no key named like it. The body is validated against the route's schema for `article`, or a `@Schema` on the model class, then `DbModelHydrator` builds the model with `fill()`.
- `article.update(changes)` fills the loaded row and writes only the columns that changed. The `ArticleChanges` schema allows a partial body and refuses unknown keys.
- Nothing is saved for you. `@AsModel()` returns an unsaved model and `@FromModel()` a loaded one; `insert()`, `update()` and `destroy()` are your calls.

## Variations

- **A natural key in the url.** `@FromModel<typeof Article>({ paramField: 'slug', queryField: 'Slug' })` on `@Get('by-slug/:slug')` loads by `Slug` instead of the primary key.
- **The key from elsewhere.** `paramType: ParameterType.FromQuery` (or `FromBody`, `FromHeader`) reads the key from `?article=12`, the body or a header.
- **Relations in the reply.** `@FromModel<typeof Article>({ include: ['Author'] })` always populates `Author`; reply with `dehydrateWithRelations()`.
- **A model as a plain `@Body()`.** `@Body() article: Article` builds the model the same way as `@AsModel()`.
- **Narrower routes, same model.** Read routes for nested urls are in [Serve a nested resource scoped to its parent](02-scope-a-nested-resource-to-its-parent.md).

## Pitfalls

- Name the argument after the url placeholder, or set `paramField`. A `@FromModel()` that reads a parameter the request does not have answers 400 and names the parameters the request has.
- A model with a composite primary key needs `queryField`: one url value cannot address two columns, and the route answers 400.
- Without a route schema or a `@Schema` on the model, `@AsModel()` checks no types: `fill()` drops unknown keys and takes the rest as sent. Give every write route a schema.
- Do not rely on `@Hidden()` to protect a column from clients. It keeps a value out of responses; `@Guarded()` keeps it out of `fill()`.
- Bootstrappers must run before `DI.resolve(Orm)`. Otherwise `OrmHttpBootstrapper` misses the ORM: no model gets `DbModelHydrator` or the `filter()` statics.

## See also

- [Route arguments](../02-route-args.md)
- [Bootstrapping](../01-bootstrapping.md)
- [Models: guarded columns](../../orm/02-models.md#guarded-columns)
- [Build a validated JSON API for one resource](../../http/recipes/01-build-a-json-api.md)
- [Let clients filter a listing](03-let-clients-filter-a-listing.md)
