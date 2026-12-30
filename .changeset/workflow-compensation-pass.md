---
"@spinajs/workflow": patch
---

The compensation pass of an activation moved from the internal activation context to an internal class of its own. Compensations run, retry and are journaled as before.
