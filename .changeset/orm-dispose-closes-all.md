---
"@spinajs/orm": patch
---

`Orm.dispose()` closes every connection and read replica also when one of them fails to close, then rejects with one `AggregateError` naming each that failed; it stopped at the first failure before and left the rest open.
