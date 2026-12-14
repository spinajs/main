# Serve a nested resource scoped to its parent

Urls like `/authors/5/articles/12` promise that article 12 belongs to author 5. Checking that by hand is easy to forget, and a forgotten check leaks other authors' rows. `@FromModel()` adds the parent condition itself when the route also takes the parent's key, so a mismatched pair answers 404.

## When to use

- A resource lives under a parent in the url: articles of an author, lines of an order, members of a team.
- Rows are addressed by a natural key (`Slug`, `Uuid`) unique only within the parent.

## What you need

- Packages: `@spinajs/orm-http`, `@spinajs/orm`, `@spinajs/http`
- The child model declares a `@BelongsTo` relation to the parent. Relations: [Load related records](../../orm/recipes/02-load-related-records.md).
- App setup as in [Build create, read, update and delete routes for a model](01-build-crud-routes-for-a-model.md).

## Steps

1. Declare both models. The relation name, `Author`, is what `@FromModel()` matches a route argument against. `@Guarded()` on the foreign key keeps clients from moving an article to another author through `fill()`.

2. Take the parent key with `@Param()` declared **after** `@FromModel()`. Route arguments are extracted right to left, so `author` is read first and its value reaches the lookup of `article`.

```ts sample
import { BaseController, BasePath, Created, Get, Ok, Param, Post } from '@spinajs/http';
import { BelongsTo, Connection, Guarded, Model, ModelBase, Primary, SingleRelation } from '@spinajs/orm';
import { AsModel, FromModel } from '@spinajs/orm-http';

@Connection('default')
@Model('authors')
export class Author extends ModelBase<Author> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('default')
@Model('articles')
export class Article extends ModelBase<Article> {
  @Primary()
  public Id: number;

  @Guarded()
  public author_id: number;

  public Slug: string;

  public Title: string;

  @BelongsTo(Author, 'author_id', 'Id')
  public Author: SingleRelation<Author>;
}

const NEW_ARTICLE = {
  type: 'object',
  properties: {
    Slug: { type: 'string', pattern: '^[a-z0-9-]+$' },
    Title: { type: 'string', minLength: 1 },
  },
  required: ['Slug', 'Title'],
};

@BasePath('authors')
export class AuthorArticlesController extends BaseController {
  /** GET /authors/5/articles: 404 for an unknown author instead of an empty list. */
  @Get(':author/articles')
  public async list(@FromModel() author: Author) {
    const articles = await Article.where('author_id', author.Id).orderByDescending('Id').take(50);
    return new Ok(articles.map((a) => a.dehydrate()));
  }

  /** GET /authors/5/articles/12: WHERE Id = 12 AND author_id = 5 */
  @Get(':author/articles/:article')
  public one(@FromModel() article: Article, @Param() author: number) {
    return new Ok({ ...article.dehydrate(), author });
  }

  /** GET /authors/5/by-slug/release-notes: WHERE Slug = 'release-notes' AND author_id = 5, with Author populated */
  @Get(':author/by-slug/:slug')
  public bySlug(@FromModel<typeof Article>({ paramField: 'slug', queryField: 'Slug', include: ['Author'] }) article: Article, @Param() author: number) {
    return new Ok({ ...article.dehydrateWithRelations(), author });
  }

  /** POST /authors/5/articles  { "Slug": "release-notes", "Title": "Release notes" } */
  @Post(':author/articles', { article: NEW_ARTICLE })
  public async create(@FromModel() author: Author, @AsModel() article: Article) {
    article.author_id = author.Id;
    await article.insert();
    return new Created(article.dehydrate());
  }
}
```

3. Try it:

```sh
curl localhost:3000/authors/5/articles/12
# 200 when article 12 has author_id 5
curl localhost:3000/authors/6/articles/12
# 404: the row exists, but not under author 6
curl localhost:3000/authors/999/articles
# 404: unknown author
```

## How it works

```mermaid
sequenceDiagram
  participant Http as extractRouteArgs
  participant Param as FromParams
  participant Arg as FromDbModel
  participant DB as Article.query()
  Http->>Param: author (last argument, extracted first)
  Param-->>Http: Payload.Param.Args = { author: 5 }
  Http->>Arg: article, with that payload
  Arg->>DB: WHERE Id = 12
  Arg->>DB: Author relation matches key author, AND author_id = 5
  DB-->>Arg: firstOrThrow(OrmNotFoundException)
```

- `@Param()` puts its value in the payload handed to the next route argument. `FromDbModel` reads that payload and, for every belongs-to relation whose name matches a key (case-insensitive, `_` prefix allowed), adds `WHERE <foreign key> = <value>`. See [Route arguments](../02-route-args.md#frommodeloptions).
- `paramField` names the url parameter; `queryField` names the column it is matched against. Parent scoping and `include` still apply, which is why `queryField` beats a custom `query`.
- `include: ['Author']` populates the relation on every call of that route.

## Variations

- **Let the client pick relations.** `@FromModel() article: Article, @Query() include: string[]` populates what `?include=["Author"]` names. Validate the names: [Page, sort and include relations in a listing](04-page-sort-and-include-a-listing.md) shows `@Include()` with an allowlist.
- **A model class chosen at request time.** `model: () => SomeArticleClass` in the options is evaluated per request, for a subclass the app registers after the controller is decorated. The handler keeps the base type.
- **Any other lookup.** `query: function (routeParams, value) { return this.where(...); }` replaces the generated query. It drops the key column, the parent condition and the includes, so add them yourself.

## Pitfalls

- A parent `@Param()` declared **before** `@FromModel()` is extracted after it, and the lookup is not scoped. The route still works, and leaks rows.
- The argument must be named like the relation (`author` for `Author`), not like the foreign key (`author_id`).
- A matching parent key with an empty value answers 400 (`no key for relation Author was provided`).
- Natural keys like `Slug` need a unique index per parent in the database; `@FromModel()` returns the first match.

## See also

- [Route arguments](../02-route-args.md)
- [Relations](../../orm/06-relations.md)
- [Build create, read, update and delete routes for a model](01-build-crud-routes-for-a-model.md)
- [Let clients filter a listing](03-let-clients-filter-a-listing.md)
