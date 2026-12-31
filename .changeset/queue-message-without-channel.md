---
"@spinajs/queue": major
"@spinajs/queue-amqp-transport": major
"@spinajs/queue-sqs-transport": patch
"@spinajs/queue-stomp-transport": major
---

A message or class without a channel is refused: when its route names none and the connection has no `defaultQueueChannel` (jobs) or `defaultTopicChannel` (events), `QueueClient.getChannelForMessage()` throws `InvalidArgument`. It used to return `undefined` as the channel. On AMQP `emit()` and `subscribe()` then threw a `TypeError`; on STOMP `subscribe()` did, and `emit()` sent to a destination called `undefined`; on SQS `emit()` failed with an error of the AWS SDK.

An empty `channel` in a route (`channel: ''`, or `''` in a list) counts as none, as an empty string route already did: the message goes to the default channel of the connection, and without one it is refused. Before, AMQP published it with an empty routing key, `emit()` resolved, and no queue got the message.

**Breaking:** these calls now fail with that error, `QueueService.emit()`, `consume()` and `stopConsuming()` too. Set the missing default on the connection, or a `channel` in `queue.routing`. An emit that the outbox takes is refused later, when the relay publishes the row.

**Breaking for tests:** a `MemoryQueueClient` with `options.deferred: true` and no default channels used to deliver, because publisher and subscriber shared the channel `undefined`. Give its connection both defaults, for example `defaultQueueChannel: '/queue/test'` and `defaultTopicChannel: '/topic/test'`. The default mode does not use channels and needs none.
