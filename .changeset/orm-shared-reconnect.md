---
"@spinajs/orm": patch
---

Statements and the health probe that lost the same connection share one reconnect. Before, each of them called `connect()` of the driver for itself: every call opened a pool of its own and replaced the one another had just opened. A statement that learns of the loss after the reconnect runs again on the new pool and leaves the connection state alone.
