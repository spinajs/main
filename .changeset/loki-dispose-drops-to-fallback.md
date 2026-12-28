---
"@spinajs/log-source-graphana-loki": patch
---

`GraphanaLogTarget` hands the entries of a last push that fails while it is disposed to `OnDropped`, so a fallback target writes them; a transient error lost them before.
