---
"@spinajs/queue-sqs-transport": patch
---

The options of a `queue.connections` entry with `service: 'SqsQueueClient'` (or a subclass) are checked and filled with defaults by a schema on the class before the client is created. An entry without a `name`, or with a value out of range (for example `maxMessages: 11`, a negative `receiveErrorBackoffMs`, a malformed `endpoint` or half a static key pair), now fails the boot with `InvalidConfiguration`. A client your code creates itself has to get `checkOptions(SqsQueueClient, entry)` from `@spinajs/configuration`: the class no longer fills defaults.
