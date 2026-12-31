---
"@spinajs/queue-amqp-transport": patch
"@spinajs/queue-sqs-transport": patch
"@spinajs/queue-stomp-transport": patch
"@spinajs/util": patch
---

Less code for rare timing cases in the AMQP, SQS and STOMP transports. Publish retries on AMQP and STOMP start at 200 ms, which is not an option. With heartbeats off, `dispose()` of a STOMP connection waits until the broker confirms the disconnect.
