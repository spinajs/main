---
"@spinajs/audit": minor
---

`AuditTrail.sinceEach(seq, query?)` reads the events after `seq` on every connection the trail's reader walks (`AuditReader.listEach`), page by page, each page `{ connection, events }`. A table trail walks its own connection, then every other connection that holds its table, so events a transaction wrote on another connection are read too; `since()` still reads one connection. A `seq` or `afterSeq` above 0 needs `query.source`, since a position belongs to one connection. An `AuditTrail` implemented outside this package needs the new method.
