---
"@spinajs/replay-orm": minor
---

`HistoryStateSource` is the `StateSource` of `@spinajs/replay` over ORM models: `keys(entity, ids)` and `select(entity, where)` rebuild rows at an instant from their current rows and their row history, with a named gap where the history cannot prove the state (coverage, the ambiguity window, a write past the ORM, a forgotten row, a row that changes while the replay reads it).
