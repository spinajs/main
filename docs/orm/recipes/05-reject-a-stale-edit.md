# Reject a stale edit with optimistic locking

Two editors open the same article; the second save silently overwrites the first. Add a version column with `@Version()`: every write through the model then matches the row only while it still holds the version that was read, and a stale write throws `OptimisticLockError` instead of overwriting.

## When to use

- Users edit the same record from forms or API clients, and a lost update is a bug.
- Background jobs and requests change the same counter (stock, balance) and you do not want to hold row locks.

## What you need

- Packages: `@spinajs/orm` and a driver; `@spinajs/http` to answer conflicts with 409
- An integer `NOT NULL` column for the version, for example `Revision`

## Steps

1. Add the column in a migration and mark it on the model with `@Version()`.

2. In the edit handler, load the row, put the client's data on it, including the version the client read, and update.

3. For a background job, re-read and retry on `OptimisticLockError`.

   ```ts sample
   import { Connection, Migration, Model, ModelBase, OptimisticLockError, OrmDriver, OrmMigration, Primary, Version } from '@spinajs/orm';

   @Migration('default')
   export class AddArticleRevision_2026_12_03_09_00_00 extends OrmMigration {
     public async up(connection: OrmDriver): Promise<void> {
       await connection.schema().alterTable('articles', (table) => {
         const revision = table.int('Revision').notNull();
         revision.default().value(1);
         revision.addColumn();
       });
     }

     public async down(connection: OrmDriver): Promise<void> {
       await connection.schema().alterTable('articles', (table) => {
         table.dropColumn('Revision');
       });
     }
   }

   @Connection('default')
   @Model('articles')
   export class Article extends ModelBase<Article> {
     @Primary()
     public Id: number;

     public Title: string;

     public Body: string;

     public Views: number;

     @Version()
     public Revision: number;
   }

   export interface ArticleEdit {
     Title: string;
     Body: string;
     // the Revision the client received with the article
     Revision: number;
   }

   export async function editArticle(id: number, edit: ArticleEdit): Promise<Article> {
     const article = await Article.getOrFail(id);
     article.fill({ Title: edit.Title, Body: edit.Body, Revision: edit.Revision });

     // UPDATE ... SET Revision = <edit.Revision + 1> ... WHERE Id = ? AND Revision = <edit.Revision>
     // throws OptimisticLockError when another save got there first
     await article.update();
     return article;
   }

   export async function addViews(id: number, views: number): Promise<Article> {
     for (let attempt = 1; ; attempt++) {
       const article = await Article.getOrFail(id);
       article.Views += views;

       try {
         await article.update();
         return article;
       } catch (err) {
         if (!(err instanceof OptimisticLockError) || attempt === 3) {
           throw err;
         }
       }
     }
   }
   ```

```mermaid
sequenceDiagram
  participant A as Editor A
  participant B as Editor B
  participant Db as articles row
  A->>Db: read (Revision 4)
  B->>Db: read (Revision 4)
  A->>Db: UPDATE ... WHERE Revision = 4
  Db-->>A: 1 row, Revision now 5
  B->>Db: UPDATE ... WHERE Revision = 4
  Db-->>B: 0 rows
  B-->>B: OptimisticLockError (HTTP 409)
```

## How it works

1. An insert through the model (`insert()`, `create()`, `save()` of a new model) sets the version to 1.
2. `update()`, `save()` of a loaded model and `archive()` write `SET Revision = old + 1 ... WHERE Revision = old`, then hold the new version.
3. `destroy()` adds `WHERE Revision = old`.
4. A statement that changes no row throws `OptimisticLockError` with `model`, `key` and `expectedVersion`. Inside `save()` the whole graph rolls back and the models get their previous values back.
5. `OptimisticLockError` extends `ConcurrencyConflict` from `@spinajs/exceptions`; `@spinajs/http` answers it with 409 `application/problem+json` carrying those three fields.

Details: [Optimistic locking](../22-optimistic-locking.md).

## Variations

- Send the version to clients as part of the model: it is a normal column, so `dehydrate()` and `toJSON()` include it.
- A bulk `Article.update({ ... }).where(...)` increments the version of every row it matches, so copies read before it are refused afterwards.
- `save({ reload: true })` keeps the version the model was read at, so a stale model is still refused.

## Pitfalls

- Bulk `Model.destroy()` builders, raw SQL and `save()` orphan deletes do not check the version: they have no "old version" to compare.
- `InsertBehaviour.InsertOrReplace` is refused on a versioned model; it would restart the version of an existing row.
- After an upsert (`InsertBehaviour.InsertOrUpdate`) the model holds version 1 whatever the row holds. Reload it before you update it.
- A retry loop must re-read the row each time. Retrying `update()` on the same stale instance fails again.
- Require `Revision` in the request schema. `fill()` skips an undefined value, so an edit without it keeps the version just loaded and overwrites the other save.
- Only one `@Version()` property per model, typed `number`.

## See also

- [Optimistic locking](../22-optimistic-locking.md)
- [Run several writes in one transaction](04-run-writes-in-a-transaction.md)
- [`@spinajs/http` error handling](../../http/11-error-handling.md)
