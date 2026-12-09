# Invalidation

Every write the ORM makes to the table of a `@Cacheable` model bumps tags after its transaction commits. A write to
any other table bumps nothing and costs one registry lookup.

| Write | Tags it bumps |
|---|---|
| `instance.update()`, `instance.destroy()`, `save()` of a loaded row | `row:<table>:<key>`, `part:` of the row's old and new partition values, `any:<table>` |
| insert whose keys are known: given in the payload, or reported by the connection for every row (`RETURNING` on sqlite and Postgres) | `row:` of each key, `part:` of its partition values, `any:<table>` |
| `Model.update(...).where(key, v)`, `Model.destroy(v)` on a model without `partitionBy` | `row:` of the keys, `any:<table>` |
| any other write: bulk updates and deletes, inserts whose keys the connection does not report (several rows on MSSQL, an insert built without a model), upserts, truncate, schema changes, rows loaded without their partition columns, a partition value without an exact text (`'05'`, a boolean, a date, a raw expression, a column left to its default), an update that sets the primary key, a write with a `whereOnJoin()` condition | `any:<table>`, `bulk:<table>`: every entry of the table |

A `row:` or `part:` entry also carries `bulk:<table>`; a list of one customer's invoices therefore survives a change to
another customer's invoice, and a lookup by key survives a change to another row. No write reads a row to find its
tags: they come from what the code that issued the write already held.

## After the commit

Inside a transaction the bumps wait for the outermost commit. A rollback drops them; a savepoint that rolls back drops
the ones queued inside it. Outside a transaction they apply when the statement returns. A failure of the cache is
counted (`cache.error`, `op: 'publish'`) and never fails the write, with one exception: with `DbTagBus`,
an invalidation that cannot be appended to the tag log inside the write's transaction fails it ([The tag log](03-tag-log.md)).

`afterCommit` callbacks run in the order they were queued, outside the transaction. A cached read in a callback you
queued before the write runs before the write's bumps and may get the old entry: queue it after the write, or call
`onPrimary()` on it.

A bus that extends `TransactionalTagBus` carries the bumps inside the write's transaction instead (`publishIn`), and
this process applies them after the commit. Such a bus calls `recentBumps.record(bumps)` for every bump it delivers
to this process, its own and those of other processes: the replica guard does not subscribe to it.

## Writes the ORM cannot see

Raw SQL through `executeSql` or a driver's `executeOnDb`, another application and triggers bypass the ORM. Name them:

| Call | Tags |
|---|---|
| `invalidateModel(Invoice)` | every entry of the table |
| `invalidateRow(Customer, 1)` | the row (a model without `partitionBy`) |
| `invalidateRow(Invoice, 1, { customer_id: 5 })` | the row and its partition; without the partition values, the whole table |

Both publish like a write: inside a transaction, after its commit, and with `DbTagBus` a failed append to the tag log
fails that transaction with `CacheTagLogWriteFailed`. A model that is not declared cacheable throws
`InvalidArgument`. Every entry also has a TTL, capped by `cache.maxTtl`.
