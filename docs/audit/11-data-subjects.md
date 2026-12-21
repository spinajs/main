# Data subjects

An event's `subject` is the row or thing it happened to; its `dataSubject` is the **person** that row is about. An update of order 7 has the subject `{ type: 'orders', id: '7' }`; when order 7 belongs to user 42, its data subject is `'users:42'`. The two are kept apart so that everything recorded about one person can be found, and erased, whichever rows it touched.

`dataSubject` is a string of at most 255 characters (`AUDIT_WIDTHS.data_subject`), by convention `<subject type>:<id>`. A producer may set it on the input; `record()` refuses an empty or longer one with `AuditConfigError`.

## The resolver port

A producer such as the ORM history observer knows the row it wrote, not the person behind it. When an input carries no `dataSubject`, the service asks every registered `DataSubjectResolver`, in registration order, and stamps the first answer that is not `undefined` or empty, cut to 255 characters. Without a resolver, or when none answers, the event has no data subject.

```ts sample
import { DataSubjectResolver } from '@spinajs/audit';
import type { AuditInput } from '@spinajs/audit';
import { Injectable } from '@spinajs/di';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

@Injectable(DataSubjectResolver)
export class OrderOwner extends DataSubjectResolver {
  of(input: AuditInput): string | undefined {
    const after: unknown = input.data?.after;
    const user: unknown = isRecord(after) ? after.UserId : undefined;
    return input.subject?.type === 'orders' && (typeof user === 'number' || typeof user === 'string') ? `users:${String(user)}` : undefined;
  }
}
```

`@spinajs/privacy/audit` registers a resolver built from the `@DataSubject` and `@PersonalData` marks of the models, and forgets the person on every trail when they are erased ([Privacy: audit trail](../privacy/08-audit.md)); write your own only for events no model describes.

What a resolver must know:

- **It sees the payload before masking.** The input it gets is the producer's, so a column the trail masks or hashes is still readable to it; the stored event is masked as usual.
- **Its answer is stored as is** unless the trail hashes, masks or omits `dataSubject`; never derive it from a field the trail masks. The built-in `security` trail hashes it (`SECURITY_HASH_PATHS`).
- **It runs in the write path.** It is called once for every input without a data subject, inside a transactional write too, and synchronously: keep it to a look at the input, with no query and no I/O. It must not throw for a subject type it does not know; a throw fails the `record()` call.
- **It sees only what the producer captured.** A history spec in columns mode, or one that `exclude`s or `mask`s the foreign key that names the person, leaves the key out of `data.before`/`data.after`, and the resolver cannot find it.
- **A value a producer set wins.** The resolver is not asked for an input that names its own `dataSubject`.

## Kept after an erasure

`dataSubject` is a sealed field ([Integrity and verification](07-integrity-and-verification.md)): an erasure blanks the payload and keeps the string, as it keeps `subject` and `actor`. Choose data-subject keys that are not themselves personal data you must erase, such as surrogate ids.

## Reading the events about a person

`audit().trail(name).about(dataSubject, query?, source?)` reads the events whose `dataSubject` is exactly that string, by `seq`, with the options of every other read (`limit`, `order`, `kinds`, `from`, `to`, `allScopes`). It reads one connection: `source` when given (it wins over `query.source`), else the trail's own. A table trail written transactionally keeps events on the connection of each audited write, so a caller that wants every event about the person reads each connection that holds the trail table.

```ts sample
import { audit } from '@spinajs/audit';

export async function historyOfUser(id: number) {
  return audit().trail().about(`users:${id}`, { limit: 500 });
}
```

A data subject must be 1 to 255 characters; `about`, `aboutEach` and `forgetDataSubject` refuse any other with `AuditConfigError` before they read or blank. A reader that does not filter by `AuditFilter.dataSubject` (one written for an earlier version) would return other people's events: `about` and `aboutEach` check every event they get and refuse with `AuditNotSupported` instead.

### Reading across connections

`aboutEach(dataSubject, query?)` walks the events about the person on every connection the trail's reader reads, page by page, each page `{ connection, events }` oldest first (`query.order` is ignored). It runs on `AuditReader.listEach`: by default the pages of `list` on one connection, the trail's own or `query.source`; a table trail also walks every other connection that holds the trail's table, as `forget` does. A shipping trail read through `ArchiveAuditReader` walks every source of the archive that holds events of the person: the trail's own first (`connection` undefined), then the others by name, the same sources `forgetDataSubject` without a `source` blanks ([Shipping](06-shipping.md#reading-an-archive)). A subject export reads through it.

```ts sample
import { audit } from '@spinajs/audit';

export async function countEventsAbout(person: string): Promise<number> {
  let count = 0;
  for await (const page of audit().trail().aboutEach(person, { limit: 500 })) count += page.events.length;
  return count;
}
```

## Forgetting a person

`forgetDataSubject(dataSubject, source?)` blanks the payload of every event about the person, erasure records excepted, and keeps their hashes, exactly as `forget(subject)` does for one subject ([Erasure](08-erasure.md)). It then records one erasure record per connection it redacted on: `kind: 'custom'`, `action: 'erasure'`, `subject: { type: 'data_subject', id: <dataSubject> }`, `dataSubject` set, `data: { redacted: <count> }`. It returns how many events it blanked; running it again blanks nothing and records again.

`forgetSubjects(type, ids, source?)` erases many subjects of one type in one call, for the rows an erasure deleted or blanked: the events of `{ type, id }` for every listed id are blanked, and one erasure record is written per subject that had events, per connection, in one write. It returns how many events it blanked.

```ts sample
import { audit } from '@spinajs/audit';

export async function eraseUser(id: number, orderIds: readonly string[]): Promise<number> {
  const trail = audit().trail('history');
  return (await trail.forgetDataSubject(`users:${id}`)) + (await trail.forgetSubjects('orders', orderIds));
}
```

A reader written for an earlier version refuses both with `AuditNotSupported` (the defaults of `redactDataSubject` and `redactSubjects` on `AuditReader`). `MemoryAuditReader` of `@spinajs/audit/testing` answers both.

### Masked, omitted and hashed data subjects

The trail's own `omit`, `mask` and `hash` lists decide what `data_subject` holds:

| The trail lists `dataSubject` in | `about` and `forgetDataSubject` |
| --- | --- |
| nothing | match the string as given |
| `omit` or `mask` | refuse with `AuditConfigError`: the column holds nothing or `***` |
| `hash`, with `audit.hashKey.secret` set | match its keyed hash; the erasure record's `subject.id` is that hash, never the raw string |
| `hash`, without `audit.hashKey.secret` | refuse with `AuditConfigError`: the key is random per process, so a look-up in another process would match nothing and read as "erased" |

An `omit`, `mask` or `hash` given on one `record()` call is not known to the trail: events written that way are not found.

`aboutUnavailable(trailConfig(name))` tells why `about` would refuse a trail for one of these reasons, without reading it; a boot check follows it with one small read ([Can this trail be read by data subject?](02-reading-the-trail.md#can-this-trail-be-read-by-data-subject)).

### Table trails

`@spinajs/audit-orm`'s `TableAuditReader` filters and blanks by `data_subject` with a byte-exact comparison, on every connection that holds the trail table: the trail's own connection (or `source`) first, then every other boot connection whose database has the table, each with its own erasure record. A connection with no event of the person gets none. `forgetSubjects` selects the matching rows in chunks of 500 subject ids, keeps only the ids equal byte for byte to a requested one (a MySQL column collation is case-insensitive by default; `Ab` and `ab` stay two subjects), and blanks them by primary key, 500 rows per statement.

`verify` accepts a data-subject erasure record as the explanation of the payloads it blanked ([Integrity and verification](07-integrity-and-verification.md#erasure-records)).

The migration `AuditEventDataSubject_2026_12_15_00_00_00` adds the index `audit_event_data_subject (data_subject, seq)` to the default `audit_event` table. A trail table of your own, the `history` trail's `orm_history` included, needs the same index next to the `AuditTrailTableMigration` subclass that creates it (an archive gets it from `AuditArchiveTableMigration`, see [Shipping](06-shipping.md#reading-an-archive)):

```ts sample
import { AuditDataSubjectIndexMigration } from '@spinajs/audit-orm';
import { Migration } from '@spinajs/orm';

@Migration('default')
export class OrmHistoryDataSubject_2026_12_15_00_00_01 extends AuditDataSubjectIndexMigration {
  protected override table(): string {
    return 'orm_history';
  }
}
```

Without it, `about` and `forgetDataSubject` scan the table. On Postgres the index build blocks writes to the table while it runs; on a large trail table run the migration in a quiet window.

### Tenants

Reads and erasures by data subject run in the caller's scope. Inside a tenant scope they see and blank that tenant's events only, and the erasure record is written in that tenant; events of the person written in another tenant, across all tenants or with no scope stay. A table trail confines them through `@spinajs/tenancy-orm`, `MemoryAuditReader` by the event's `tenant`. Outside a tenant scope, or in an all-tenants scope, `{ allScopes: true }` reads every tenant's events; inside a tenant scope a table trail refuses it.
