---
"@spinajs/queue-amqp-transport": major
---

`subscribe()` and `QueueService.consume()` throw `InvalidArgument` (`subscriptionId <id> already names the queue of <topic> …`) when one connection uses a `subscriptionId` for message classes or topic names on different topics. The id is the name of the broker queue, so both topics fed one queue with a consumer for each class, and about half of the events reached the consumer of the other class and were acked without a handler. Classes routed to exactly the same topics can still share an id. Two topic names under one id are refused too, also with one callback for both, which lost nothing before: give each topic its own id, and pass the same callback twice. Queue names do not change.

Migration, for `consume(OrderPlaced, a, 'billing', true)` and `consume(InvoicePaid, b, 'billing', true)` on two topics:

1. Give each topic an id of its own, for example `billing-orders` and `billing-invoices`, and deploy. Their queues are created and get every new event.
2. The old queue `billing` is not deleted. It keeps the messages that wait in it, and stays bound to both topics, so it goes on collecting. Remove its two bindings, for example in the RabbitMQ management page. An event published between steps 1 and 2 is in the old and in a new queue, so it is handled twice when you also do step 3.
3. If messages wait in `billing`, handle them with one handler for all classes: `queue.get('<connection>').subscribe('billing', async (message) => { ... })`, which consumes the queue by its name and tells the classes apart by `message.Name`. Do not consume it with `consume()` and one of the classes: the messages of the others are skipped and acked.
4. Delete the queue `billing` when it is empty.
