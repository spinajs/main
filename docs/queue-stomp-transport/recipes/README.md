# queue-stomp-transport recipes

Task-first guides to the STOMP transport of `@spinajs/queue`: connecting over WebSocket with TLS and replicas, riding out broker restarts, and per-subscriber event retries with ActiveMQ virtual topics. For jobs, events, routing and the outbox in general, see the [queue recipes](../../queue/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Connect to a STOMP broker over WebSocket](01-connect-to-a-stomp-broker.md) | You set up ActiveMQ or RabbitMQ Web-STOMP, with TLS, credentials and several replicas |
| [Keep working through broker restarts](02-keep-working-through-broker-restarts.md) | The broker restarts or fails over, and emits, consumers and readiness probes must cope |
| [Retry failed events per subscriber with virtual topics](03-retry-events-per-subscriber.md) | A failed event handler must be retried for its own service only, and replicas must share events |
