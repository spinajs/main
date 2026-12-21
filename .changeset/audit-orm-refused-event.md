---
"@spinajs/audit": minor
"@spinajs/audit-orm": minor
"@spinajs/orm": minor
"@spinajs/authz-orm": patch
---

One event the database refuses no longer loses the other events of its deferred batch. PostgreSQL has no NUL character in text, so an event about an id with a NUL dropped every event written with it, up to `audit.deferred.maxBatch`.

`@spinajs/audit-orm` now stores such a text escaped, as `%nul:` followed by the text with `%00` for the NUL. Reads, erasure, shipping and the queue consumer use the original text; seals cover the stored one, so tables sealed before still verify. `record()` measures an action, subject or data subject with a NUL in its escaped form, on every database, so one too long once escaped is refused at the call like any other too long text. A batch longer than one insert is now written in one transaction: until now a batch that failed after its first 50 events was reported as lost although those were stored, and was stored twice when a retry succeeded.

`eventOf(driver, row)` reads a row of a trail table with the original texts; `toStored(row)` keeps the stored ones.

A store may throw the new `AuditEventRefused` when it can never hold one of the events. A deferred write, and a confirmed one on a `continue` trail, is then appended event by event, and only the refused events are reported as lost.

`@spinajs/orm` exports `storedText(driver, text)` and `originalText(driver, stored)`, the escape both `@spinajs/audit-orm` and `@spinajs/authz-orm` use.
