---
'@spinajs/queue': patch
---

`QueueClient.getMaxRetriesForMessage()` and `getDeadLetterChannelForMessage()` read the routing table through `getRouteOption()`. One rare difference: when the first route of a list that declares `deadLetterChannel` declares an empty text, the message goes to the connection's `defaultQueueDeadLetterChannel`, no longer to the channel of a later route in the list.
