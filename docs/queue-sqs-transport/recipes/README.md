# queue-sqs-transport recipes

Task-first guides to the Amazon SQS transport of `@spinajs/queue`: connecting with AWS credentials or LocalStack, ordered FIFO queues, and retries with dead-letter queues. For jobs, events, routing and the outbox in general, see the [queue recipes](../../queue/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Connect to Amazon SQS, and to LocalStack in development](01-connect-to-sqs.md) | Jobs and events should go through SQS in AWS, and through a local emulator in development and CI |
| [Keep each order's messages in order with a FIFO queue](02-keep-messages-in-order-with-fifo.md) | The messages of one entity must be handled in the order they were sent, and a repeated send must not reach the queue |
| [Retry and dead-letter failed SQS messages](03-retry-and-dead-letter.md) | Failed messages need a pause before the next attempt and must end in a dead-letter queue, by the SQS redrive policy or by the transport |
