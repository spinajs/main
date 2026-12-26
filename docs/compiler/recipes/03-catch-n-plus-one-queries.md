# Catch N+1 queries and unloaded relations at build time

A loop that awaits a query per row turns one page into a hundred round trips, and a loop that reads a relation the query never loaded sees `undefined`. `spinajs build` follows query results through each function and reports both, with the fix in the message.

## When to use

- A list endpoint or report is slow, and you suspect a query per row.
- A relation reads as empty inside a loop although the rows have related data.
- You want the build to fail on these patterns in a package with strict ORM types.

## What you need

- Packages: `@spinajs/orm` and a driver, `@spinajs/cli` and `@spinajs/compiler` as dev dependencies
- Models with relations: see [Load an order with its customer and lines](../../orm/recipes/02-load-related-records.md)

## Steps

1. Write the code as you would, and build. Both functions below compile, and both are wrong.

```ts
// Don't: ORM101, Author is never loaded, so Value is undefined for every post
export async function titlesWithAuthors(): Promise<string[]> {
  const posts = await Post.where('Published', true);
  return posts.map((p) => `${p.Title} by ${p.Author.Value?.Name}`);
}

// Don't: ORM102, one SELECT per id
export async function authorsByIds(ids: number[]): Promise<Author[]> {
  const out: Author[] = [];
  for (const id of ids) {
    out.push(await Author.get(id));
  }
  return out;
}
```

```bash
npx spinajs build
```

```text
warning ORM101 src/blog/feed.ts:5 relation Post.Author is read but never populated; add .populate('Author')
warning ORM102 src/blog/feed.ts:12 N+1: a query is awaited inside a loop; load the rows once before the loop ( whereIn, populate ) or batch them
```

2. Fix them. Load the relation with the query that loads the rows, and load a list of rows with one `whereIn`.

```ts sample
import { BelongsTo, Connection, Model, ModelBase, Primary, SingleRelation } from '@spinajs/orm';

@Connection('default')
@Model('authors')
export class Author extends ModelBase<Author> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('default')
@Model('posts')
export class Post extends ModelBase<Post> {
  @Primary()
  public Id: number;

  public Title: string;

  public Published: boolean;

  public author_id: number;

  @BelongsTo(Author, 'author_id')
  public Author: SingleRelation<Author>;
}

export async function titlesWithAuthors(): Promise<string[]> {
  // one statement for the posts with their authors joined in
  const posts = await Post.where('Published', true).populate('Author');
  return posts.map((p) => `${p.Title} by ${p.Author.Value?.Name}`);
}

export async function authorsByIds(ids: number[]): Promise<Author[]> {
  if (ids.length === 0) {
    return [];
  }
  return await Author.query().whereIn('Id', ids);
}
```

3. Make the findings errors in packages where you want the build to fail on them. A package that opts into strict ORM column types gets `ORM101` and `ORM102` as errors, and `spinajs build` exits with `1` on an error. The opt-in is one declaration file in the package's `src/`, which also turns on [strict typed queries](../../orm/18-typed-queries.md#turn-on-strict-mode):

```ts title="src/orm-strict.d.ts"
export {};

declare module '@spinajs/orm' {
  interface OrmTypeRegistry {
    strictColumns: true;
  }
}
```

   Without it, `spinajs build --fail-on-warning` fails on them too, together with every other warning.

## How it works

While it builds a package's fragment, the compiler follows query results inside each function body: `await`, local variables and aliases, destructuring, `filter`/`find`/`slice`/`[i]`, `for…of`, `for await … of query.stream()`, and the callbacks of `map`, `forEach`, `reduce`, `flatMap` and `Promise.all(xs.map(…))`. A typed `populate()` counts as loading that relation, nested paths (`populate('Author.Company')`) included. Relations in SpinaJS never load on access, so a read of an unloaded relation is a correctness bug, not only a slow query. The full rules are in [N+1 diagnostics](../n-plus-one.md).

## Variations

- **A loop that must stay.** Put a comment with a reason directly above the statement that holds the loop. Without a reason it suppresses nothing.

```ts
// spinajs-orm-ignore ORM102: the import sends at most three ids
for (const id of ids) out.push(await Author.get(id));
```

- **Loading a relation of rows you already hold.** `await post.Author.populate()` inside a loop is an `ORM102` as well. Load the relation in the query that fetched the rows instead.
- **Writes in a loop** (`insert`, `update`, `destroy`, `create`) are not reported. To save many rows in fewer statements, see [Save an order and its lines in one call](../../orm/recipes/03-save-a-model-graph.md).

## Pitfalls

- **Helpers that take rows as parameters are not followed.** `function render(posts: Post[])` that reads `p.Author.Value` gets no `ORM101`: the analysis stays inside one function. Load relations where the rows are queried, and keep the reads in the same function, or the build cannot help.
- **No finding is not proof.** The rules read what the build can follow; rows that come from another function's return value are not followed either.

## See also

- [N+1 diagnostics](../n-plus-one.md)
- [Load an order with its customer and lines](../../orm/recipes/02-load-related-records.md)
- [Typed queries](../../orm/18-typed-queries.md)
- [Find and fix wiring mistakes with spinajs doctor](01-fix-doctor-findings.md)
