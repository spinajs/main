---
"@spinajs/queue-amqp-transport": major
---

A message received over AMQP has `CreatedAt` as a luxon `DateTime`, as its type says and as on STOMP and SQS; 3.x delivered the ISO text. A body that is JSON but not an object (`5`, `"text"`, `[]`) goes to the dead-letter queue and no longer reaches the handler. Migration: where a handler of an AMQP message reads `CreatedAt` as text, for example `DateTime.fromISO(message.CreatedAt)`, use the `DateTime` itself.
