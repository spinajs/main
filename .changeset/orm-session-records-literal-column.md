---
"@spinajs/orm": minor
---

`whereInSessionRecords()` takes literal column names in strict column mode, as `whereInSessionList()` and the other where-methods do: a field may name a column the model does not declare when it is written as a literal (`'legacy_column'`), while a plain `string` or a template pattern is still refused. Loose mode and the compiled SQL are unchanged.
