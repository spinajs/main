---
'@spinajs/queue': minor
---

Under `queue.deduplicateEvents`, the redelivery of an event whose dedup claim failed backs off: 1 s, 2 s, 4 s and so on, up to `CLAIM_FAILURE_REDELIVERY_MAX_MS` (64 s, new), for as long as the store is down; it is never dropped or dead-lettered. An in-flight duplicate still waits the time left on the holder's lease. The count travels in the new standard header `x-forced-count` (`QueueHeaders.ForcedCount`), which the delivery decision writes on every forced retry and sets to `0` on any other decision of a copy that carried it; `forcedCountOf(headers)` reads it, and `withoutTransportHeaders()` drops it, so a received message emitted again does not carry it. On an SQS FIFO queue in `retryMode: 'transport'` a forced retry extends the visibility and writes no header, so a failed claim waits 1 s every time.
