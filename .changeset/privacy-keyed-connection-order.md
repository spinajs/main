---
"@spinajs/privacy": patch
---

`erase()` orders its connections by the writes that have rows: a schema whose deletes cut paths across two connections in both directions no longer refuses every subject, only a subject whose rows cut paths in both directions (rows reached through the cut on each side). A dry run refuses exactly where the real run does.
