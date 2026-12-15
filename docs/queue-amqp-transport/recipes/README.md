# queue-amqp-transport recipes

Task-first guides to running `@spinajs/queue` on RabbitMQ: a TLS connection that reconnects by itself, the exchanges and queues your events and jobs become, and retries held by the broker. For everything that does not depend on the transport, see the [queue recipes](../../queue/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Connect to RabbitMQ over TLS](01-connect-over-tls.md) | The app talks to a remote broker with a vhost, secrets from the environment and a health check |
| [Fan out events and share jobs across workers](02-fan-out-events-and-share-jobs.md) | Several services need every event, and jobs should spread over worker processes |
| [Retry and dead-letter messages on RabbitMQ](03-retry-and-dead-letter.md) | Failed messages should come back after a pause, and you must see which ones gave up and why |
