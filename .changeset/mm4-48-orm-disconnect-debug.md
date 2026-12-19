---
"@spinajs/orm": patch
---

From the 3.x merge-up (#934): a planned disconnect (`Orm.dispose()`, a migration tool closing its `Orm`) is logged at debug instead of warn; a connection lost after the last reconnect attempt is still logged at warn.
