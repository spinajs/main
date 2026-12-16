---
"@spinajs/privacy": minor
---

`PrivacyListener.writesOn?(): Iterable<OrmDriver>` names the connections a listener writes on when told `erased`. `erase()` (one scope, each tenant part, and the per-tenant route before any tenant is written) refuses a transaction of the caller open on any of them, as on its own connections: the listener's writes would join that transaction, and a rollback would undo an audit forget the report claims. `PrivacyAuditRecorder` names every ORM connection, since a table trail forgets on every connection that holds its table. A dry run stays allowed.
