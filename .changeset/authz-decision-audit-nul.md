---
"@spinajs/authz-orm": patch
---

`DbDecisionAudit` no longer drops an audit record with a NUL character on PostgreSQL. PostgreSQL has no NUL in text, so the `authz_audit` row of a denial for an id with one was refused and only logged as failed. The text is now stored escaped, as in the decision log: `%nul:` followed by the text with `%00` for the NUL.
