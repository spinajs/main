---
"@spinajs/queue-stomp-transport": patch
---

`StompQueueClient` checks its `queue.connections` entry against an options schema: a missing `host` or a value out of range fails the boot with `InvalidConfiguration`, numbers and booleans from environment variables are converted, and an unknown key is logged. Code that calls `new StompQueueClient()` itself passes the entry through `checkOptions()` first. The protected methods `readTransportOptions()`, `readPrefetch()` and `readVirtualTopics()` are gone; a subclass declares its own keys with `@OptionsSchema`. An unset `login` or `password` is no longer sent as the text `undefined`.
