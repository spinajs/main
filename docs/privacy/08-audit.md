# Audit trail

`@spinajs/privacy/audit` connects personal data to `@spinajs/audit`: it names the person every audit event is about,
and it blanks that person's audit and history payloads when they are erased, and the history of the rows a retention
run blanks or deletes.
`@spinajs/audit` is an optional peer dependency; import the subpath once at start-up.

```ts
import '@spinajs/privacy/audit';
```

The import registers four classes:

| Class | Port | Does |
| --- | --- | --- |
| `PersonalDataSubjectResolver` | `DataSubjectResolver` of `@spinajs/audit` | stamps `dataSubject` on events about a person's rows |
| `PrivacyAuditRecorder` | `PrivacyListener` | blanks audit payloads on `erased` and `retained`, records `privacy.erasure` and `privacy.export` |
| `AuditExportContributor` | `SubjectExportContributor` | adds the person's audit events to an export, as `extra.audit` |
| `NoSubjectPrincipalMatcher` | `SubjectPrincipalMatcher` | recognises nobody, so every party on an exported event is `'other'` |

With `@spinajs/orm-history` installed, erasure refuses to run until this subpath is imported: an erasure writes through
the ORM, so without it the history trail would only gain one more copy of the old values
([Erasure](04-erasure.md#refusals)).

## Data subjects on events

The resolver names the person from the marks of the models, for every event recorded without a `dataSubject`
([Data subjects](../audit/11-data-subjects.md)):

- an event about a row of a `@DataSubject` model: `{ type: 'users', id: '42' }` becomes `'users:42'`;
- an event about a row of a personal model with a key column into a `@DataSubject` model, one hop away: an `orders`
  event whose `data.after` (or, for a delete, `data.before`) holds `{ UserId: 42 }` becomes `'users:42'`.

The event's subject type is matched against table names, as the history trail names its subjects; the stamp is
`<@DataSubject type>:<id>`. Only a key into the subject's primary key names the person. Rows further away (an `OrderNote` of an order)
are not stamped: that would need a query in the write path. Erasure still reaches their events through the keys it
wrote (below). The resolver sees only what the producer captured: a history spec that leaves the key column out of its
`columns`, or a `@History({ entity })` that renames the table, hides the person from it. A row with keys into two people
is stamped through the first key column in code-point order of the relation keys (for `messages` with `RecipientId`
and `SenderId`, the recipient); an update that moves a row to another person is stamped with the new one.

The registry must be resolved (`await DI.resolve(PersonalDataRegistry)` at boot) before events are stamped; events
recorded earlier carry no data subject.

## What erasure forgets

On `erased`, for every trail of `trailNames()` (the built-in `default`, `history` and `security`, and every trail in
`audit.trails`) except those listed in `privacy.audit.keep`:

1. `forgetDataSubject('users:42')` blanks every event stamped with the person, when the event's `subjectErased` is
   true. A failed erasure tells `erased` with its committed part only and `subjectErased: false` until the subject is
   erased ([Erasure](04-erasure.md)), the rule `forgetAudit` applies: the person's rows remain, so only step 2 runs, and
   the rerun forgets the rest;
2. `forgetSubjects(<table>, keys)` blanks the events of every row the erasure blanked, deleted or blanked outward, one
   call per table, with the keys of `report.steps` (`captureKeyText` text, as the history trail stores them). This
   covers the rows the resolver does not stamp and the events the erasure itself wrote. Rows a `nullify` step unlinked
   are left: they are other people's rows that pointed at a deleted one.

Forgetting by row errs towards erasing too much. It blanks a row's whole history, events from before the row became
the person's included (an order moved from user 7 to user 42). On a table trail it walks every connection that holds
the trail table, so when two connections have a table of the same name with overlapping keys, the other connection's
events about those keys are blanked too.

Payloads are blanked and their hashes kept, so sealed trails still verify. Each trail writes its own erasure records,
and then one record of the erasure as a whole goes to the default trail:

```json
{ "kind": "custom", "action": "privacy.erasure", "subject": { "type": "data_subject", "id": "users:42" },
  "data": { "redacted": { "default": 0, "history": 7 }, "subjectErased": true, "partial": [], "notErasable": ["security"] } }
```

`subjectErased: false` marks the record of a failed erasure's committed part, a rerun is pending, or the record of a
tenant part of an erasure across tenants, whose global part tells `true` ([Erasure](04-erasure.md)).

It has no `dataSubject` and is not the reserved `erasure` pair, so a later erasure of the same person does not blank
it. An export writes `privacy.export` with `data: { rows }` in the same shape.

`report.audit` says what happened on each trail:

```ts
const report = await privacy().erase({ type: 'users', id: 42 });
report.audit;
// { erased: ['default', 'history'], partial: [], notErasable: [{ trail: 'security', reason: '… cannot be read …' }] }
```

### Keeping a trail

```json
{ "privacy": { "audit": { "keep": ["legal"] } } }
```

A kept trail is neither read nor blanked: use it for records you must keep under a legal obligation.

### Which trails cannot be erased

Before it blanks anything, the recorder reads one event of every trail. A trail whose store has no reader (the read
throws `AuditNotSupported`, as the built-in `security` trail on `LogAuditStore` does) is **not erasable**: it is
reported in `report.audit.notErasable` with the reason, and the erasure goes on. Payloads on such a trail are never
erased, so it must hash or mask personal fields when it writes; `security` hashes `SECURITY_HASH_PATHS`.

A trail whose `mask` or `omit` lists `dataSubject` cannot be searched by person: only the events of erased rows are
forgotten there, and the trail is reported in `report.audit.partial`.

Every other error fails the erasure: a probe that fails for another reason (a store name nobody registered, a lost
connection), and any error of a forget on a trail that passed the probe, among them a reader that lists but cannot
redact by data subject (`AuditNotSupported` from `forgetDataSubject`), a trail table that is missing, or a trail that
hashes `dataSubject` without `audit.hashKey.secret`. Migrate the table or list the trail in `privacy.audit.keep`.

## A required listener

The recorder is `required` and `erasesAudit`. Its failure fails `erase()` with `ErasureFailed`, whose `audit` names
the trail (`privacy: audit trail 'history' could not be erased: …`); the rows are erased by then. Replay the report once
the trail is back:

```ts
try {
  await privacy().erase({ type: 'users', id: 42 });
} catch (err) {
  if (err instanceof ErasureFailed) await privacy().forgetAudit(err.report);
}
```

`forgetAudit` forgets the history of the rows the failed erasure deleted, which a rerun of `erase` could no longer
find.

The recorder's `writesOn()` names every ORM connection: a table trail forgets on every connection that holds its table,
and which ones do only a statement can tell. So with `@spinajs/privacy/audit` imported, `erase()` refuses inside a
transaction of yours on any connection, before any write; a dry run is still allowed.

## Retention

On `retained`, which a retention run tells for the rows it blanked or deleted, the recorder runs
`forgetSubjects(<table>, keys)` on the same trails. It writes no `privacy.erasure` record. Trails in
`privacy.audit.keep` and trails that cannot be read back keep those events, and the run's result does not report them.
Its failure fails the retention run of that model; the rows stay written, and the next run does not tell them again
([Retention, refusals and failures](05-retention.md#refusals-and-failures)).

## Audit events in an export

`privacy().export()` adds, under `extra.audit`, the events about the person on every trail of `trailNames()` except
those in `privacy.audit.keep`, oldest first:

```json
{
  "audit": {
    "trails": {
      "history": [{ "seq": 7, "action": "update", "at": "2026-11-02T10:00:00.000Z", "actor": "other", "subject": { "type": "orders", "id": "10" }, "dataSubject": "users:42", "redacted": false, "data": { "changed": ["DeliveryAddress"] } }]
    },
    "unavailable": [{ "trail": "security", "reason": "audit: trail \"security\" hashes dataSubject without audit.hashKey.secret; …" }]
  }
}
```

- A table trail is read on its own connection and on every boot connection that holds its table, because
  transactional events sit on the connection of each audited write. Connections opened later, per tenant, are not read.
- A trail that cannot be read by data subject is listed in `unavailable` with the reason: one whose `mask` or `omit`
  lists `dataSubject`, one that hashes it without `audit.hashKey.secret`, and one whose store has no reader. The first
  two are told from the trail's configuration. Any other read error fails the export, among them a trail whose `store`
  names no registered `AuditStore`.
- Each event loses `origin`, the client address. Its `actor` and `onBehalfOf` become `'other'` unless they are the
  person's own principal: the staff and other users on the person's events are not handed over (GDPR Art. 15(4)).
  Blanked events are included as they are stored, with `redacted: true`.

The default `SubjectPrincipalMatcher` recognises nobody. Register one that knows how a principal key relates to the
data subject key, so the person's own actions keep their actor:

```ts
import { DI } from '@spinajs/di';
import { SubjectPrincipalMatcher } from '@spinajs/privacy/audit';

class UserIsSubject extends SubjectPrincipalMatcher {
  public isSubject(principal: string, dataSubject: string): boolean {
    return dataSubject.startsWith('users:') && principal === `user:${dataSubject.slice('users:'.length)}`;
  }
}

DI.register(UserIsSubject).as(SubjectPrincipalMatcher);
```

Register it after `@spinajs/privacy/audit` is imported: the matcher registered last is the one the export uses.

The events are read in the async context of the export: inside `acme` only the events written in `acme`. Export a
global subject, such as a user who works in several tenants, outside any tenant scope or across tenants
(`runAcrossTenants(reason)`) to get its events of every tenant; inside one tenant the others are not read.

## Reads of personal columns

`@spinajs/privacy/audit-orm` (optional peer `@spinajs/audit-orm`) records who read personal data. With

```json
{ "privacy": { "audit": { "reads": true } } }
```

and the subpath imported, every personal model that has no read rule of its own, or of an ancestor, gets
`registerAuditReads(model, { mode: 'query', columns: <its personal columns> })` when `PersonalDataRegistry` resolves:
one `read` event per select that returns a personal column, on the default trail, `onFailure: 'reject'`
([Read auditing](../audit/03-read-auditing.md)). A select of `Order.Id` and `Order.Amount` records nothing; a select of
`Order.DeliveryAddress` records `{ kind: 'read', action: 'orders.read', data: { columns: ['DeliveryAddress'], rows, filter } }`.
A personal model with no marked column (`@PersonalData.Model` alone) records every select. A personal subclass gets
its own rule over its personal columns and those of its base; models that share one table are covered by one rule on
the base.

A model with its own `@AuditReads` keeps it. Register an app's own rule before boot, with `@AuditReads` or
`registerAuditReads` at import: once the registry has resolved, `registerAuditReads` on a model this subpath covered
throws "already has a read rule". The events carry the caller's tenant: a select inside `acme` records `tenant: 'acme'`.
The registry resolves with the ORM; selects that run before the ORM has resolved are not recorded.

## Tenant scope

The recorder runs in the async context of the call that raised the event. Inside a tenant scope every read and forget
is confined to that tenant: erasing `members:42` inside `acme` leaves the events about `members:42` written in
`globex`.

## The `orm_history` index

`forgetDataSubject` looks events up by `data_subject`. The default trail table has an index on it; the history trail's
`orm_history` table needs one of your own next to its table migration, or each erasure scans the table
([Data subjects, table trails](../audit/11-data-subjects.md#table-trails)).

## What is not erased

- payloads on a trail whose store cannot be read back (`report.audit.notErasable`);
- on a trail that masks or omits `dataSubject`, events not keyed by an erased row (`report.audit.partial`);
- events about rows reached through a `@History({ entity })` that renames the table;
- the actor, on-behalf-of and origin columns of events the person performed, and the `data_subject` string itself:
  they are sealed fields;
- the decision log of `@spinajs/authz`, workflow inputs and step results, and stored idempotency replies until their
  ttl.
