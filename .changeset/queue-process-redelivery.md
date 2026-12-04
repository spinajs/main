---
"@spinajs/queue": patch
"@spinajs/tracing": minor
---

A `process` span whose handler asked for a redelivery (`RedeliverLater`) is no longer marked ERROR; it carries `spina.queue.redelivery: true`. `SpinaAttr.QueueRedelivery` is new.
