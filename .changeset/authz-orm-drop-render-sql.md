---
"@spinajs/authz-orm": minor
---

The string contract of row level security terms is removed: `PlanTermCompiler.renderSql`, `RlsSqlContext`, `rlsContext`, `sessionPrincipalsMatch` and the `SESSION_SUBJECT_KEYS`, `SESSION_PRINCIPALS` and `SESSION_BYPASS` constants are gone. A term takes part in a policy by implementing `applyRls(args, where, row)`; a term without it is one the database cannot evaluate (AUTHZ020, or widened under `rls: 'partial'`).
