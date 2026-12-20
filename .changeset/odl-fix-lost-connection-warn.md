---
"@spinajs/orm": patch
---

A connection lost after the last reconnect attempt is logged at warn again, as #2676 made it; the move to `ConnectionLifecycle` dropped the flag and logged it at debug.
