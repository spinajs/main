# Optimistic locking

`@Version()` marks one integer column that versions the row. A write through the model matches the row only while it still holds the version the model was read at. When it no longer does, the statement changes no row and the write throws `OptimisticLockError`; inside `save()` the whole graph rolls back.

```ts
@Model('invoice')
export class Invoice extends ModelBase {
  @Primary()
  public Id: number;

  public Total: number;

  @Version()
  public Revision: number;
}
```

Declare the column `NOT NULL` in the migration: `table.int('Revision').notNull()`. A `bigint` column works too: a version that arrives as a string of digits (pg returns `bigint` that way) is read as a number; any other string counts as no version and the write is refused.

## Which writes are versioned

| Path | Versioned |
|---|---|
| `insert()`, `Model.create()`, `save()` of a new model | Sets the column to 1. A failed instance `insert()` puts the previous value back |
| static `Model.insert(data \| data[])` (seeds, fixtures) | A model starts at 1; a plain object keeps a version it supplies and starts at 1 otherwise. A failed static insert leaves the 1 on the objects |
| `update()`, `save()` of a loaded model, `archive()` | `SET Revision = old + 1 … WHERE Revision = old`, then the model holds the new version |
| `destroy()` | `WHERE Revision = old`; a `@SoftDelete` destroy also sets `Revision = old + 1` |
| `save({ reload: true })` | The model keeps the version it was read at, so a stale model is still refused; a row that is gone throws instead of being inserted again |
| bulk `Model.update(…)` | `SET Revision = Revision + 1` on every row it matches, so copies read before it are refused. A row whose version is NULL stays NULL. A version column in the data throws `InvalidArgument`; to repair versions, write them with `driver.update()` |
| bulk `Model.destroy(…)` builders, raw SQL | No: a bulk statement has no "old version" |
| `save()` orphan deletes (`OrphanPolicy.Delete`) | No: they delete by key |
| upserts (`InsertBehaviour.InsertOrUpdate`) | An existing row keeps its version; the model holds 1 afterwards, so reload it before you update it |
| `InsertBehaviour.InsertOrReplace` | Refused with `InvalidOperation`: a replace would restart the version of an existing row |

## Important behaviour

- `update()` and `save()` of a model without changes send no statement, so the version stays.
- A row with a `NULL` version (written before the column existed) is matched with `Revision IS NULL` and gets version 1.
- A model loaded without the version column, for example with `select('Id', ...)`, has no version. Its write is refused with `OptimisticLockError`, so keep the column in the select list.
- `@Version()` does not stop two reads of the same row. It only refuses the later write. To hold a row while you work on it, lock it in a [transaction](./08-transactions.md).

A model that `save()` inserts with a deferred self-referencing foreign key (a cycle in the graph) is written by an INSERT and a follow-up UPDATE, so it ends at version 2.

`save()` runs in one transaction, so a stale row anywhere in the graph rolls back the whole graph. The models of that graph get back the column values, versions and change baselines they had before the call, and models it inserted get their `auto` keys back, so an edit to a row that was written and then rolled back is still pending: refresh the stale row and call `save()` again. `archive()` puts `ArchivedAt` back when it is refused.

The static insert writes the version and generated keys back onto the objects you pass.

## The error

`OptimisticLockError` carries `model`, `key` and `expectedVersion` (`null` when the model had none), and extends `ConcurrencyConflict` from `@spinajs/exceptions`. `@spinajs/http` answers it with 409 `application/problem+json`, with those three fields as extension members. The static `OptimisticLockError.problemFields` lists them, see [HTTP error mapping](../exceptions/03-http-error-mapping.md).

A REST client sends back the version it read. Fill it onto the loaded model (`model.fill(body)`) before `update()`, and a stale edit then answers 409 instead of overwriting. Make the version required in the request: without it the model keeps the version just loaded, and nothing is refused.

## Related

- [Reject a stale edit](./recipes/05-reject-a-stale-edit.md): the full recipe, with a retry for background jobs.
- [Models](./02-models.md#decorators): `@Version()` among the other decorators.
- [Unit of work](./07-unit-of-work.md): how `save()` rolls back a graph.
- [Transactions](./08-transactions.md): row locks and retries.
