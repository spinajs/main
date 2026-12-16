---
"@spinajs/tenancy-orm": patch
---

A resume that a deletion overtook is refused: the lifecycle record the resume read is a condition of its statement, so a deletion that wrote its record after the resume read the row keeps the tenant `suspended` and goes on, and the resume fails with `ConcurrencyConflict`. Before, the resume moved the tenant to `active` under a started deletion.
