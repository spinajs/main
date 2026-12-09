---
"@spinajs/orm": patch
---

`save()` of a model declared on `default` or on a `db.Aliases` name no longer throws "save() cannot span connections" when the graph's models resolve to the same connection; models on really different connections are still refused.
