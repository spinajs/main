---
"@spinajs/email-verification-orm": patch
---

Uses `rowsAffected` from `@spinajs/orm` instead of a local copy; a driver that reports a non-number `RowsAffected` now reads as 0 deleted or moved rows.
