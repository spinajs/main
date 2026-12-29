---
"@spinajs/queue-sqs-transport": patch
---

An SQS message whose body is a JSON array is treated as unparseable, like every other body that is not a JSON object. It reached the handler before and was then deleted. In `redrive` mode such a message now stays on the queue until the redrive policy or the retention period removes it.
