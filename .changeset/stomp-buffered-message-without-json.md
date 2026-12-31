---
"@spinajs/queue-stomp-transport": patch
---

A message that cannot be written as JSON, for example one with a `BigInt` field, now rejects its own `emit()` also when it was emitted while the broker was away. The other messages that waited for the connection are sent, and `whenReady()` resolves.
