---
"@spinajs/queue-stomp-transport": patch
---

A second `resolve()` on a STOMP connection no longer builds a second `stompjs` client. Before, it did, and `dispose()` reached only the latest one, so the first kept reconnecting forever and held the process alive. Now, while the client is active, a second `resolve()` returns the first call's outcome: the pending promise to a concurrent caller, a resolved one once connected, also while the client reconnects after a lost connection. A first connect that failed deactivates its client, so a `resolve()` after a failed boot still builds a new client and tries again.
