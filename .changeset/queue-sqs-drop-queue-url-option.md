---
"@spinajs/queue-sqs-transport": major
---

The deprecated, never-read `options.queueUrl` of `ISqsConnectionOptions` is removed: put queue URLs in `defaultQueueChannel`, `defaultTopicChannel` or `queue.routing`.
