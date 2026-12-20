# Reading the trail

`audit().trail(name?)` returns the `AuditTrail` of one trail (`default` without a name). Reads go to the reader of the trail's store.

| Method | Returns |
| --- | --- |
| `byActor(actor, query?)` | Events whose `actor` is that principal key. |
| `of(subject, query?)` | Events about one `{ type, id }`. |
| `byTrace(traceId, query?)` | Events of one request; the id must be 32 lowercase hex digits. |
| `since(seq, query?)` | Events after a `seq`, for a consumer that pages through the trail. |
| `sinceEach(seq, query?)` | Every page of events after a `seq`, on every connection that holds the trail's table (only `query.source` when given). |
| `forget(subject, source?)` | See [Erasure](08-erasure.md). |
| `verify(source?, pinned?)` | See [Integrity and verification](07-integrity-and-verification.md). |
| `verifyEach()` | `{ connection, report }` per connection that holds the trail's table, the trail's own first (`connection` undefined); see [Integrity and verification](07-integrity-and-verification.md). |

`AuditQuery` narrows a read:

| Field | Default | Meaning |
| --- | --- | --- |
| `limit` | 100 | 1 to 1000; anything else is refused with `AuditConfigError`. |
| `order` | `asc` | By `seq`. |
| `afterSeq` | none | Only events after this `seq`. |
| `beforeSeq` | none | Only events before this `seq`: the cursor of a newest-first page ([Newest first, page by page](#newest-first-page-by-page)). |
| `kinds`, `actions` | all | Only these kinds or actions; an empty list returns nothing. |
| `subjectType` | all | Only events about subjects of this type. |
| `from`, `to` | none | Bounds on `at`, both inclusive. |
| `source` | the trail's `connection` | The connection whose events are read. |

```ts sample
import { audit } from '@spinajs/audit';

export async function invoiceHistory(id: string) {
  return audit().trail().of({ type: 'invoice', id }, { kinds: ['data'], order: 'desc', limit: 20 });
}

export async function page(after: number) {
  const events = await audit().trail().since(after, { limit: 500 });
  return { events, next: events.length > 0 ? events[events.length - 1].seq : after };
}
```

## Newest first, page by page

With `order: 'desc'` a read answers the newest events. `beforeSeq` continues below them: pass the `seq` of the last event of a page to get the next one, until a page is shorter than `limit`. No event comes twice, whatever is recorded meanwhile. One can be missing: `seq` is given at the insert and the event becomes visible at the commit, so a transaction that commits late can add an event with a lower `seq` than events already read. A loop that has passed that `seq` does not show it. Paging with `afterSeq` has the same limit.

```ts sample
import { audit } from '@spinajs/audit';
import type { StoredAuditEvent } from '@spinajs/audit';

const PAGE = 50;

export async function* newestFirst(person: string): AsyncGenerator<readonly StoredAuditEvent[]> {
  let beforeSeq: number | undefined;
  for (;;) {
    const events = await audit().trail('security').about(person, { order: 'desc', limit: PAGE, beforeSeq });
    if (events.length > 0) yield events;
    if (events.length < PAGE) return;
    beforeSeq = events[events.length - 1].seq;
  }
}
```

`beforeSeq` is a position on one connection, like `afterSeq`. `of`, `byActor`, `byTrace`, `since` and `about` read one connection and take it as it is; `sinceEach` and `aboutEach` walk every connection and refuse it with `AuditConfigError` unless `query.source` names one. They still read oldest first, so there it is the upper end of the walk. The trail does not check that `beforeSeq` is a number it can use: a cursor that comes from a request must be validated as a whole number by the caller.

A custom reader that ignores `beforeSeq` would answer the same page again, so every one of these reads checks what it gets and throws `AuditNotSupported` instead ([An `AuditReader`](10-custom-stores-and-sinks.md#an-auditreader)).

## What comes back

A read returns `StoredAuditEvent`s: the `AuditEvent` plus `seq`, its position in the table it was read from, and `redacted`, true when an erasure blanked its payload (`data` is then `{}`). The payload is stored as canonical JSON, so its keys come back sorted, whatever order the producer wrote them in. `at` comes back as a `Date` with millisecond precision on every dialect.

`tenant` is the tenant scope the event was written in when `@spinajs/tenancy` is installed: the tenant id, `*` for an event written across all tenants (`runAcrossTenants`), empty with no tenant scope. It is never taken from the event's input; on an HTTP route it is the tenant `@spinajs/tenancy-http` resolved and admitted (`tenancy.http.resolvers`). `AmbientAuditContext` reads it from the shared request store; an application `AuditContext` overrides `tenant()` to name it otherwise.

## Events on several connections

A transactional event is written on the connection of the audited write, a confirmed or deferred one on the trail's `connection` (or the `connection` the write named). One trail can therefore have a table on several connections, each with its own `seq`. A read covers one of them: `query.source`, else the trail's connection. Pass `source` to read the events written transactionally on another connection; `seq`, `afterSeq` and `beforeSeq` are positions on that connection only.

`sinceEach(seq, query?)` reads all of them: it walks the trail's own connection, then every other connection that holds the trail's table, page by page (with `query.source`, that connection only) (`AuditReader.listEach`, as `aboutEach` and `forget` do). Each page is `{ connection, events }`, `connection` undefined for the trail's own. Events come oldest first on each connection (`query.order` is ignored); connections are not merged by time. A position belongs to one connection, so a `seq` or `afterSeq` above 0, or any `beforeSeq`, is refused with `AuditConfigError` unless `query.source` names the connection to resume. A connection whose catalog cannot be read fails the walk instead of being left out.

```ts sample
import { audit } from '@spinajs/audit';

export async function countWritesSince(from: Date): Promise<number> {
  let count = 0;
  for await (const page of audit().trail().sinceEach(0, { kinds: ['data'], from, limit: 1000 })) count += page.events.length;
  return count;
}
```

For a shipping trail, `source` selects the connection whose buffer held the event; see [Shipping](06-shipping.md#reading-an-archive).

## `Model.audit()`, `row.audit()` and `auditOf()`

`@spinajs/audit-orm` reads what was recorded about a model and a row: `auditOf(Model, trail?)` and `auditOf(row, trail?)`
for any model, and `Model.audit(trail?)` and `row.audit(trail?)` on a model marked `@Auditable()`, which declares their
typing with an interface merged with the class and a `declare static` line. The subject type is the model's table name and the subject id the primary key: a string as it is, a number or bigint in decimal (a number outside the safe integer range has none, see [Limits](09-limits.md)), a `Buffer` or typed array as lowercase hex, a composite key as its parts joined with `:` (`%` and `:` in a part escaped as `%25` and `%3A`). A producer that records events about rows names them with `auditSubjectType(model)` and `auditSubjectId(key)` so these reads find them, passing the key as the loaded model holds it (after its converters), not the raw column value: a binary key with a converter gives hex from the raw column but the converted text from the model. `@AuditReads` does so: it names a read row by its key passed through the key column's converter, so the read of a `@Uuid()` row is recorded under the dashed uuid that `row.audit()` and `Model.audit().of()` look up. A converter whose model value has no subject text (a `@DateTime()` key) leaves the key as the database returned it. Reads recorded before this, under the hex of the raw bytes, keep that id: read them with `audit().trail(name).of({ type, id: <the hex> })`.

```ts sample
import { Auditable, auditOf } from '@spinajs/audit-orm';
import type { AuditableModel, AuditableRow } from '@spinajs/audit-orm';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

export interface Invoice extends AuditableRow {}

@Connection('default')
@Model('invoice')
@Auditable()
export class Invoice extends ModelBase<Invoice> {
  declare static audit: AuditableModel['audit'];

  @Primary()
  public Id: number;
}

@Connection('default')
@Model('customer')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;
}

export async function audited(invoice: Invoice) {
  const ofRow = await invoice.audit().entries({ limit: 50 });
  const ofOne = await Invoice.audit('billing').of(42);
  const changedSince = await auditOf(Customer).since(1000, { source: 'default' }); // a model without the mark
  return { ofRow, ofOne, changedSince };
}
```

`registerAuditable(Model)` marks a class that cannot carry the decorator. `registerAuditable(Model, false)` takes the
mark back: it removes the `audit()` the mark installed on that class and its rows, and does nothing on a class that was
never marked. `@Auditable(false)` is its decorator form and, unlike `@Auditable()`, needs neither declaration. A
subclass of a marked base keeps the member it inherits, and the inherited `Sub.audit()` keeps reading the subclass's
events, so the `false` form has no effect on a subclass of a marked base. `auditOf` reads a model whatever its mark.
`@Auditable()` on an abstract base class covers its concrete subclasses, each reading the events of its own table; the
abstract class itself has no table, so its `audit()` throws `AuditConfigError`, as on any class without one.

```ts
@Auditable(false)
export class Member extends ModelBase<Member> {}

registerAuditable(Invoice, false); // Invoice.audit and row.audit are gone; auditOf(Invoice) still reads its events
```

`Model.audit(trail?)`, `row.audit(trail?)` and `auditOf` read the `default` trail unless named. When the model's connection is not the trail's, both are read and merged by `at`: transactional events sit on the model's connection, the others on the trail's. Such a merged read refuses `afterSeq` and `beforeSeq` (positions on one connection); pass `source` to page one of them. A connection that cannot be reached fails a merged read instead of returning part of it. `row.audit()` on a row without a primary key value is refused.

## `AuditNotSupported`

Thrown when the trail cannot answer from this application: its store has no reader (`LogAuditStore`, a shipping trail without `reader`), its reader ignores `beforeSeq`, or, for `verify`, the trail is not sealed or its reader cannot verify.

## Can this trail be read by data subject?

Not every trail answers `about` ([Data subjects](11-data-subjects.md#reading-the-events-about-a-person)), and the reason is in its configuration, not in the person asked about. `aboutUnavailable(config, container?)` makes the checks `about` makes before it asks the trail's reader: it resolves to the message of the error `about` would throw there, or to `undefined` when they pass. It reads no event, so it does not find what only a read finds, an unknown connection name included.

A feature that needs the trail, such as a page that shows users their own sign-in history, makes two checks at boot, so that a wrong configuration stops the start instead of failing on the first user: first `aboutUnavailable`, which needs no database, then one `about` with `limit: 1`:

```ts sample
import { AuditConfigError, aboutUnavailable, audit, trailConfig } from '@spinajs/audit';

export async function assertHistoryReadable(trail: string): Promise<void> {
  const reason = await aboutUnavailable(trailConfig(trail));
  if (reason !== undefined) throw new AuditConfigError(reason);
  // Nobody has this key: the read only proves that the trail answers.
  await audit().trail(trail).about('probe:0', { limit: 1 });
}
```

Run it after the migrations, because the read needs the trail's table. When the feature is optional, leave it out on a reason instead of throwing.

What `aboutUnavailable` answers:

| Reason | What to change |
| --- | --- |
| The trail's `mask` or `omit` lists `dataSubject`, so the events do not say whom they are about. | List it in `hash`, or in none of the three. Events already recorded stay unreadable by person. |
| The trail's `hash` lists `dataSubject` and `audit.hashKey.secret` is not set, so the key is random per process. | Set the secret. Events hashed before that are not found. |
| The trail cannot be read from this application: its store has no reader (`LogAuditStore`, a shipping trail without `reader`), or no store is registered under its name. | Give the trail a store with a reader, such as `TableAuditStore` of `@spinajs/audit-orm`, and import the package that registers it. |
| A shipping trail's `reader` names a reader that is not registered. | Import the package that registers it, or correct the name. |
| A `TableAuditStore` trail uses the table of another trail, or the buffer or seal table of `@spinajs/audit-orm`. | Give the trail a `table` of its own. |

What only the read finds:

- The trail's `connection` names no ORM connection, or, on a shipping trail read through `ArchiveAuditReader`, `archiveConnection` is unknown or not set, or the archive table belongs to another trail.
- The table is missing, or the connection is down.
- A custom reader ignores `dataSubject`; this shows once the trail holds an event.

The built-in `security` trail is refused until both its `store` and the hash secret are configured: it hashes `dataSubject` and writes to the log.

- The text names the trail, its store and configuration keys. It is for a log or a boot error; do not send it to a client.
- It looks at what is registered when it is called, so call it after the application has imported its stores and loaded its configuration.
- Pass `container` when the feature reads through `audit(container)` of a container other than the root one, and give `trailConfig` the same one: `aboutUnavailable(trailConfig(name, container), container)`. Otherwise the configuration, the hash secret and the stores of the root container are checked, not those the reads use.
- `trailConfig(name)` throws `AuditConfigError` for a trail that does not exist.

## Inside a tenant scope

A trail table holds the events of every tenant; each records the tenant it was written in (`tenant`). With `@spinajs/tenancy-orm` installed, every read of a table trail (`of`, `since`, `sinceEach`, `byActor`, `byTrace`, `Model.audit()`, `row.audit()`, `auditOf()`) inside a tenant scope answers only the events written in that tenant. Events written across all tenants (`tenant` `*`) or with no scope are read only with no scope or inside `runAcrossTenants(reason)`. A read asked with `allScopes: true` throws `NotSupported` inside a tenant scope. `verify` is neither confined nor refused: it returns a report, not events.

## Limits

- Reads apply no authorization scoping. Whoever may call `audit().trail()`, `Model.audit()`, `row.audit()` or `auditOf()` reads every event of the trail: the application decides who may.
- Events of one trail on several connections are not one ordered stream; `seq` orders one connection only. `sinceEach` reads them all, one connection after another.
- A read of a shipping trail sees an event once it was shipped: events still in the buffer are not merged in.
