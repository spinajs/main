---
"@spinajs/orm-history": patch
---

An invalid `Date` (MySQL's zero `DATETIME`) is written to the history as `{ "$invalidDate": true }` instead of `null`, so a reader no longer takes it for SQL NULL, such as a grant with no expiry.
