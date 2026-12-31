# The tag log

With `@spinajs/cache-orm` installed the tags of a write travel through the table `cache_tag_log`, carried by
`DbMessageTransport`, unless [`messageBus.transport`](../message-bus/02-transports.md#configuration) names another transport.

- A write to a cacheable model's table **inside a transaction** appends its tags to `cache_tag_log` in that
  transaction: the invalidation commits or rolls back with the write, and a process that dies right after the commit
  loses nothing.
- A write outside a transaction commits first and appends its tags in a statement of its own. If the process dies
  between the two, or the append fails, other processes keep their entries until the TTL. Put the write in a
  transaction when that matters.
- The writing process applies the tags to its caches right after the commit, before the write returns.
- Every process that uses a cache or the message bus tails the log of every connection declared in the configuration,
  every `cache.orm.tagLog.pollMs` (default 1000), and applies what other processes appended.
  Another replica is stale for at most one poll. The tail reads the primary. A failed poll is counted (`cache.error`,
  `op: 'poll'`) and retried on the next poll.
- `cache().invalidate(tags)` outside a write is a [message](#messages-of-the-message-bus), logged on
  `cache.orm.tagLog.connection` (default `default`). Inside a transaction on another connection it is not part of that
  transaction: it is logged and applied at once, and a rollback does not undo it.
- `cache.orm.tagLog.connection` must name a connection of the ORM. The shipped `default` exists only when
  `db.DefaultConnection` is set. With another name an invalidation outside a write reaches this process only: it is
  counted (`messageBus.publishFailed`) and a warning lists the known names. Reads work, and so do writes, which log
  their tags on their own connection. An application without an ORM needs no name.

## When a process starts to read

The tail starts when something in the process first listens on the [message bus](../message-bus/README.md). `CacheService`
does when it resolves, so the first cached read, the first write to a cacheable table or the first
published message starts it. A process that does none of these does not poll.

A new tail does not read the whole log. It starts after the rows created more than `cache.orm.tagLog.lagWindowMs` before
its start and applies the rest: a process that just started has no older entries in its memory. The start counts, not the
first poll, so what others append in between is not lost.

## Connections added at run time

The tail and the clean-up leave out a connection added with `Orm.addConnection()`, such as the one `@spinajs/tenancy-orm`
opens per tenant in schema mode. A write there is logged in its transaction like any other. The tenant's search path ends
with the schemas of its base connection, so the row lands in the log of the base connection, and other processes read it
there.

A run-time connection to another database is not read or pruned: declare it in `db.Connections`, or set
`messageBus.transport` to a transport that does not depend on the connection, such as
[`RedisMessageTransport`](../cache-redis/02-message-transport.md).

## The migration

`CacheTagLog_2026_11_17_00_00_00` creates the table on the default connection. For cacheable models on another
connection, for every connection a `ConnectionRouter` sends cacheable models to, and for
`cache.orm.tagLog.connection` when it is not `default`, declare an empty subclass there, with a name of its own:

```ts
@Migration('reports')
export class CacheTagLogReports_2026_11_17_00_00_01 extends CacheTagLog_2026_11_17_00_00_00 {}
```

| Column | Type | Meaning |
|---|---|---|
| `seq` | bigint, auto-increment, primary key | the order the tail reads in |
| `tag` | text, [case and accents kept apart](#the-character-set-of-tag) | one tag of the message |
| `origin` | string, 32 characters | the process that wrote the row, so that it skips its own |
| `created_at` | bigint | when it was written, in milliseconds since 1970 by the clock of the writer; indexed for the clean-up |

### The character set of `tag`

A tag holds the values your rows hold, so the column takes every character and folds none. The migration declares it with
`exact()`, and the database default does not matter:

| Database | Column `tag` |
|---|---|
| MySQL | character set `utf8mb4`, collation `utf8mb4_bin`, also in a `latin1` database |
| SQL Server | `nvarchar(max)` with collation `Latin1_General_100_BIN2` |
| Postgres | collation `C`; the characters are those of the database encoding, so use `UTF8` |
| SQLite | no collation of its own; SQLite compares text byte for byte by default |

A table you create by hand needs the same: a `tag` column that refuses a character fails the insert, and with it the
transaction of the write.

### Without the table

Without the table from the start (the migration was not run), writes still succeed and still invalidate this process's
caches; other processes keep their entries until the TTL, and a warning names the connection (the tail does not warn
about a connection no cacheable model declares). When the table exists and
the insert fails inside a transaction, the transaction fails with `CacheTagLogWriteFailed`, which names `cache_tag_log`:
let that error end the transaction. Do not catch it inside: on MySQL and SQLite the write would then commit, and the other
processes would keep their entries until the TTL. Outside a transaction the write has committed already; the
failure is counted (`messageBus.publishFailed`).

A look-up of the table that fails, for example because PostgreSQL has no free connection when the process starts, does
not count as a missing table. It has the effect of a failed insert, at a poll that of a failed poll, and the next write
or poll looks again.

## Late commits

A transaction may take a sequence number before another one and commit after it. The tail remembers every sequence it
skipped and reads it again on each poll for `cache.orm.tagLog.lagWindowMs` (default 30000); a new tail starts after the
rows created that long before it started. An invalidation whose transaction stays open longer than the window after
its write is missed by other processes and bounded by the entry's TTL. `cache.orm.tagLog.gapExpired` counts every gap
given up, also those dropped beyond the 10000 the tail keeps per connection.

A tail that starts on an empty log, as retention leaves an idle one, takes its first row at the autoincrement's
high-water mark. It reads up to 10000 sequences below that row again for `lagWindowMs`, since a late commit may be
among them, and does not count them when it gives them up. A tail that starts inside a log counts the gaps below its
first row like any other: they are sequences in flight when the process started.

## Retention

`CacheTagLog.prune()` deletes rows older than `cache.orm.tagLog.retentionHours` (default 24) on every connection the
tail reads. With `@spinajs/scheduler`, import `@spinajs/cache-orm/scheduler` to run it hourly on the leader
(`cache.orm.tagLog.retention`). An entry of that name in
[`scheduler.schedules`](../scheduler/recipes/01-run-a-recurring-job.md) changes when it runs. Without the
scheduler, inject the service and call it from a job of your own:

```ts
import { Autoinject, Injectable } from '@spinajs/di';
import { CacheTagLog } from '@spinajs/cache-orm';

@Injectable()
export class NightlyCleanup {
  @Autoinject(CacheTagLog)
  protected TagLog: CacheTagLog;

  public async run(): Promise<number> {
    return this.TagLog.prune(); // the number of deleted rows
  }
}
```

Keep `retentionHours` at least as long as `cache.maxTtl` (default 1 hour). A process that cannot read the log for longer
than the retention misses the rows deleted in that time. The cache entries they would have dropped have then ended by
their TTL.

Never truncate or recreate the table while processes run. Their tails wait for a sequence above the last one they read:
when the numbering starts again at 1, they deliver nothing until it passes that number. Restart them after such a change.

## Messages of the message bus

`DbMessageTransport` carries the messages of [`@spinajs/message-bus`](../message-bus/README.md) through the same table,
so an application with a database needs no Redis for them. The bus uses it once this package is imported. With a second
transport package installed, name one in [`messageBus.transport`](../message-bus/02-transports.md#configuration).

- Other processes hear a message at their next poll. `pollMs`, `lagWindowMs`, `batch` and the retention apply to it.
- A message is written on `cache.orm.tagLog.connection`. Inside a transaction there it commits or rolls back with that
  transaction, and the listeners of this process hear it at once and again after the commit.
- Inside a transaction on another connection the message is written at once, and a rollback there does not undo it. To make
  it a part of that transaction, publish with `publishThrough(transport.on(driver), tags)`, as the writes of cacheable models do. The
  listeners of this process then hear it once, after the commit.
- When a message cannot be written, `publish()` rejects, inside a transaction with `CacheTagLogWriteFailed`. Let that
  error through when the write must not commit without its message.
- Without the table, or without an ORM, a message stays in its process.
- The transport never reports a gap. A message whose transaction stays open longer than `lagWindowMs` is missed, as
  under [Late commits](#late-commits).

## Settings

| Key | Type | Default | Allowed values | Meaning |
|---|---|---|---|---|
| `cache.orm.tagLog.pollMs` | integer | 1000 | 10 or more | how often every process reads the log of every connection declared in the configuration |
| `cache.orm.tagLog.lagWindowMs` | integer | 30000 | 0 or more | how long a skipped sequence is read again; a new tail starts after the rows created this long before it |
| `cache.orm.tagLog.batch` | integer | 1000 | 1 or more | rows read per select, up to 10 selects per poll |
| `cache.orm.tagLog.retentionHours` | integer | 24 | 1 or more | rows older than this are deleted by `CacheTagLog.prune()` |
| `cache.orm.tagLog.connection` | string | `default` | the name of a connection | the connection that logs an invalidation made outside a write |

## Cost

Every write to a cacheable model's table inserts one row per tag (two to four for a keyed write) in its transaction;
writes to other tables insert nothing. An application that runs in one process can skip the insert:

```json
{ "messageBus": { "transport": "InProcessTransport" } }
```

The tail costs every process, per poll and per connection it reads that has the log, one select of the rows past its cursor
(more while full batches come back) and one select of its open gaps, in chunks of 500; a tail that started on an empty
log has up to 10000 of them for `lagWindowMs`, so up to 20 more selects per poll. A missing log is remembered for one
`pollMs`, so a connection it reads without one costs a table lookup on every poll.
