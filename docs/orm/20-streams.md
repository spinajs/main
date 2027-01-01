# Streams

`query.stream()` reads a large result without holding it in memory. Rows arrive one batch at a time. Each batch is hydrated, and its relations are populated, the same way `await query` does it, so a stream with `populate()` runs one relation query per batch, not one per row.

```ts
for await (const order of Order.where('Status', 'open').order('Id').populate('Items').stream({ batchSize: 200 })) {
  await ship(order);
}
```

- `batchSize` (`IStreamOptions`, default 500) is the number of rows hydrated and populated per round.
- Leaving the loop early (`break`, `return`, a throw) releases the cursor and the pooled connection.
- An error from the database or from hydration rejects the loop at the row where it happened.
- Inside `transaction()` the stream sees the transaction's own writes, but it never uses a server cursor there: it pages by keyset (below), so it needs an `order()` and a model with a primary key. A cursor would hold the transaction's connection, and the per-batch relation load or any statement in the loop body would wait for it for ever.
- Under [session settings](34-session-settings.md) (`ConnectionSessionSettings`, e.g. postgres row-level security) it pages by keyset too: the settings are transaction-local, and each page applies them in a transaction of its own.
- A query middleware that asks for a transaction (`QueryMiddleware.transactional()`) also pages by keyset; each page runs in its own short transaction. Open the transaction around the loop when the whole stream must be one.
- `stream()` cannot follow `first()`.

## Drivers

| Driver | How it reads |
|---|---|
| sqlite with read handles (a file database with `Pool.Max` above 1) in WAL mode | Steps one prepared statement on a read handle. The driver reads the journal mode at connect and never changes it: set `PRAGMA journal_mode=WAL` on the file yourself. An iterator dropped without `return()` (driven by hand with `next()`; `for await` calls it on `break`) holds its statement until it is garbage-collected or the connection closes. |
| any other sqlite database | Pages by keyset (below). Outside WAL a read in progress keeps the writer from committing, so a cursor would make every write in the loop body fail with `SQLITE_BUSY`; on the one handle of `:memory:` it would hold `BEGIN` back while the stream's next relation load waits for that transaction |
| postgres | `pg-cursor`, `batchSize` rows per fetch, parsed with the pool's own type parsers (`timestamp` as UTC). Leaving early closes the cursor and returns the client to the pool. A connection lost mid-stream rejects the loop and is dropped from the pool. |
| mysql | mysql2 row events, with the connection paused while a batch waits. Leaving before the result ends destroys the pooled connection and closes its socket, so the server stops sending. |
| mssql | tedious stream mode, with the request paused while a batch waits. Leaving early cancels the request. |
| PGlite | A `WITH HOLD` cursor: `DECLARE`, one `FETCH batchSize` per batch, `CLOSE` when the loop ends, breaks or throws. PGlite computes the whole result when the `DECLARE` commits, so the stream holds it in memory; the one session stays free between batches, so the loop body may query. A query without an order streams too. An iterator dropped without `return()` (driven by hand with `next()`) leaves the cursor and its result open until the PGlite instance closes: at `disconnect()`, or with `Options.Shared` when the last connection on the instance lets go. |
| any other driver without a cursor | Pages by keyset (below) |
| every driver, inside `transaction()` | Pages by keyset (below): a cursor would hold the transaction's connection, and the relation load of the next batch or a statement in the loop body would wait for it for ever. |

A stream on a cursor holds one pooled connection until the loop ends, so a loop body that runs a statement on the same connection name needs a second pool slot: with `Pool.Max` 1 it waits for ever. PGlite is the exception: its cursor is held by the session, not by a statement in progress, so its one session is free between batches. On postgres the open cursor also holds its snapshot and an `ACCESS SHARE` lock on the tables it reads.

A driver that has a cursor sets `supportedFeatures().streaming` and implements `executeStreamOnDb(stmt, params, { batchSize })`. A driver whose client pushes rows as events can buffer them in [`RowQueue`](../orm-sql/01-sql-driver.md#streaming) (`@spinajs/orm-sql`), which pauses the source while `batchSize` rows wait.

## Without a cursor: keyset pages

On a driver without a cursor, inside a transaction and under session settings, `stream()` runs one select per batch and continues past the last row of the previous batch (`WHERE (a > ?) OR (a = ? AND b > ?) …`). This needs:

- an `order()` on the query. Without one, `stream()` throws `StreamNotSupported`;
- a model with a primary key, which is appended to the order as the tie-breaker;
- no `take()`, `skip()`, `distinct()`, `groupBy()`, aggregate column, order by a relation column or sort through a `wrapper`;
- NOT NULL order columns. The check reads the table description before the first page and throws `InvalidArgument` for a nullable column, because the dialects do not agree on where NULLs sort (first ascending on sqlite and mysql, last on postgres) and a walk would fail only when it reached them.

Rows inserted or changed while the stream runs may or may not appear, depending on where they sort. A row present for the whole stream appears exactly once. Every page of one stream runs on the same connection, also where the connection has [read replicas](24-read-replicas.md): the stream picks it once, before the first page.

## Related

- [Keyset pagination](21-keyset-pagination.md): one page per request instead of one loop.
- [Page and stream large result sets](recipes/06-page-and-stream-large-results.md): both in one recipe.
- [Read replicas](24-read-replicas.md): which connection a stream reads.
