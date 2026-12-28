---
"@spinajs/log-common": patch
---

`BatchQueue.forceFlush()` and `shutdown()` send the buffered items when the flush that is running fails. Before, they rejected at once and the items stayed in the buffer.
