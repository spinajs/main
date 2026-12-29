---
"@spinajs/queue": minor
---

New `parseQueueMessage(body, headers, brokerId?)` for a transport: it reads a delivered message with `CreatedAt` as a luxon `DateTime`, the `MessageId` and the broker's standard headers filled in, and throws `UnparseableMessageError` for a body that is not a JSON object. The transport conformance suite has two new cases, "delivers CreatedAt as a DateTime" and "dead-letters a JSON body that is not an object"; a custom transport that runs the suite may fail them until it reads messages this way. `MemoryQueueClient` delivers `CreatedAt` as a `DateTime` too.
