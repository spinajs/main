---
"@spinajs/orm-sql": patch
---

`SqlTimeValueConverter.snapshotEquals()` compares what `snapshotValue()` returns, so the two cannot read a time differently. The answers are the same.
