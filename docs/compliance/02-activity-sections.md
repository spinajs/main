# Activity sections

Five sections read what happened in the window: the audit log (`@spinajs/audit`) and the decision log (`DecisionLogReader` of `@spinajs/authz`). They need the database those logs live in, and they read every tenant's records unless told otherwise.

```ts
const bundle = await collectEvidence(manifest, { from, to });                        // every tenant
const acme = await inTenant('acme', () => collectEvidence(manifest, { from, to }, { scope: 'current' }));
```

## Scope

| `scope` | Reads | Where to call it |
| --- | --- | --- |
| `'all'` (default) | Every tenant's records: the reads carry `allScopes`. | Outside any tenant scope, or inside `runAcrossTenants(reason)`; `spinajs compliance:evidence --all-tenants <reason>`. |
| `'current'` | The records of the scope the call runs in. | Inside one tenant: `--tenant <id>`. |

Outside any tenant scope, `'current'` reads every tenant's records too: the readers confine a read only inside a tenant scope.

`@spinajs/tenancy-orm` refuses a read of every tenant inside a tenant scope. The bundle then fails with `InvalidOperation`: `compliance: section <id> could not read its log: <the refusal>; inside a tenant scope, collect one tenant's evidence with scope 'current' (--tenant <id>), or every tenant's outside it (--all-tenants <reason>)`. Without tenancy-orm every read sees every tenant.

## Which trails are read

Every trail `trailNames()` lists (the built-in `default`, `history` and `security`, then the configured ones), each read with `AuditTrail.sinceEach()` in pages of 1000 until the window ends. A section counts page by page and keeps no more than the events it lists, so a long window does not fill memory. A trail this application cannot read (a `LogAuditStore` trail, a store that is not registered, a table that no connection has, such as the one of the built-in `history` without `@spinajs/orm-history`) is listed under `unreadable` with the reason, never counted as empty.

A table trail is read on every connection that holds its table: the trail's own, then each other one, where a transaction wrote events beside the audited rows. An event read on another connection names it in its reference (`connection`), because its `seq` is a position on that connection. A connection whose catalog cannot be read fails the bundle instead of being left out. A shipping trail is read from its archive, and only for the trail's own source until #2605 (`v4-fix-audit-orm-archive-about-every-source`) lands: until then, events it buffered on another connection are in the archive but not in the bundle.

## `personal-reads`

What was accessed: the `read` events of the window (`@AuditReads` of `@spinajs/audit-orm`).

```json
{ "total": 1002, "counts": [{ "subjectType": "patients", "actorType": "user", "count": 1001 }, { "subjectType": "invoices", "actorType": "service", "count": 1 }], "first": [{ "trail": "default", "seq": 1, "at": "2026-11-15T10:00:00.000Z", "action": "patient.read", "actor": "user:7", "subject": { "type": "patients", "id": "0" }, "outcome": "ok" }], "unreadable": [] }
```

`actorType` is the type part of the actor's `principalKey` (`user`, `service`). `first` holds the 100 oldest events of the window across every trail and connection (by time, then trail, then connection with the trail's own first, then seq), without their `data`.

## `deletions`

What was deleted when:

- `deletes`: `data` events with `action: 'delete'` (row history, `@spinajs/orm-history`), per subject type.
- `subjectErasures`: the records `AuditTrail.forget(subject)` writes for one row or person (`custom`/`erasure`), each with its trail, time, actor, subject type and `redacted` count, and its `connection` when it was written on another connection than the trail's. The subject's id is left out: the bundle is handed to auditors, and the record of who asked to be forgotten stays in the log.
- `dataSubjectErasures`: the same records for a data subject (`subject.type === 'data_subject'`).
- `privacyErasures`: the `privacy.erasure` records of `@spinajs/privacy`'s erasure, counted apart: they are the erasure of the business rows, the two above are the erasure of the log.

The three erasure lists are ordered as `first` is: by time, then trail, then connection with the trail's own first, then seq.

## `denials`

What was refused: `DecisionLogReader.summary` of the window (total, denied, per permission) and its first 100 denied records, without the facts and captured inputs a record may carry; a record keeps its `tenant` when it has one. With no `DecisionLogReader` registered (import `@spinajs/authz-orm/audit` with a database decision log) the section is left out with a note.

## `security`

The `security` events of the window (the authentication events `@spinajs/audit-authn` records), counted by action and outcome.

## `integrity`

Whether the log is whole: `verifyEach()` of every sealed trail, run over the whole chain at the time of the call, not only the window. A table trail is verified on its own connection and then on every other connection that holds its table: a transaction writes its events on the connection of the audited write, and the sealer seals each of those tables as a chain of its own. The section has one row per trail and connection; the row of another connection than the trail's own carries `connection` (the trail's own row has no `connection`, as before). Any failure after a trail's first verdict, and any failure other than `AuditNotSupported` or `AuditConfigError` (for example a connection whose catalog cannot be read, which is looked up before any connection is verified), fails the bundle.

`verify()` checks the chain on the trail's own connection. A sealed trail whose table also sits on another connection, where a transaction wrote events beside the audited rows, is not verified there: those events are counted by the activity sections but not covered by this verdict.

| Row | Meaning |
| --- | --- |
| `{ sealed: false }` | The trail has `integrity: 'none'`: nothing to verify. |
| `{ sealed: true, verified: true, tampered, complete, intact, redacted, unsealed, keylessHead, staleUnsealed, unexplainedRedactions, earlyPrunes, report }` | The seals were recomputed. `tampered` is true when one did not match. `complete` is false when verification stopped before the end of the chain: at a mismatch, or at a seal whose key is not configured here (`report.unverifiable`). `unexplainedRedactions` and `earlyPrunes` count the report's lists; `report` is the full `AuditVerifyReport`, typed by a copy in compliance, so its declarations load without `@spinajs/audit`. |
| `{ sealed: true, verified: true, tampered, complete }` | The same verdict with scope `'current'`. |
| `{ sealed: true, verified: false, reason }` | The trail is sealed, but it cannot be verified here: its reader cannot verify or verified no connection (`AuditNotSupported`), or its store is not registered (`AuditConfigError`). The bundle is still written. |

`verifyEach()` reads the whole chain, which spans every tenant, so with scope `'current'` the section carries the verdicts only: the counts and the report would describe every tenant's events.

## Without `@spinajs/audit`

`@spinajs/audit` is an optional peer. Without it the four audit sections are left out, each with the note `@spinajs/audit is not installed, so there is no audit log to read`.
