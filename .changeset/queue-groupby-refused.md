---
"@spinajs/queue": patch
---

`queue.routing.<Name>.groupBy` set to `true`, `false`, a number or `null` now fails the boot through the `queue.routing` configuration schema. Before, the validator stored it as the field name `'true'` or `'5'`, which no message has, so the mistake surfaced only at the first send to an SQS FIFO queue.
