---
"@spinajs/authz-orm": patch
---

`DbDecisionLog` and `DbDecisionAudit` store a NUL character in a text column as U+FFFD, on every database. PostgreSQL has no NUL character in text. The stored key is then not the exact key, so a replay of such a record finds no object.
