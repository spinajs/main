---
"@spinajs/queue": minor
"@spinajs/queue-amqp-transport": patch
"@spinajs/queue-sqs-transport": patch
"@spinajs/queue-stomp-transport": patch
---

`QUEUE_CONNECTION_KEYS` holds the schemas of the `queue.connections` keys that mean the same on every transport. The AMQP, SQS and STOMP transports use it instead of copies, and a transport of your own can spread it into its options schema.
