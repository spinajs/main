---
"@spinajs/audit-orm": patch
---

`forgetSubjects` blanks the rows it selected by `seq`, the primary key, instead of by `id`, which a trail table and `audit_outbox` do not index: each UPDATE of up to 500 rows no longer scans the table. What it blanks and counts is unchanged.
