---
"@spinajs/queue": patch
---

`queue.retention.interval` accepts at most 2147483647 ms (about 24.8 days), the longest time a Node timer can hold. A larger value now stops the boot with an error that names the key; before, the purge ran again and again without a pause. An application with a larger value lowers it: how old a purged row must be is `queue.retention.maxAge`, which has no such limit.
