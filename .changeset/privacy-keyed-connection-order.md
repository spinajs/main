---
"@spinajs/privacy": patch
---

`erase()` orders its connections by the writes that have rows: a schema whose deletes cut paths across two connections in both directions no longer refuses every subject, only a subject with rows on both sides of that cycle. A dry run refuses exactly where the real run does.
