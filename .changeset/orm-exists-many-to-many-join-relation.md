---
"@spinajs/orm": patch
---

The target join of `whereExist(<many-to-many relation>, callback)` carries its relation again, so a query middleware's `onJoin()` sees `join.relation` for it. The merge of v4 into the branch of #1761 had dropped the line #1548 added.
