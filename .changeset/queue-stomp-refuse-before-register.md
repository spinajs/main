---
"@spinajs/queue-stomp-transport": patch
---

A `subscribe()` that is refused on one of several channels no longer leaves its handler registered on the channels before it.
