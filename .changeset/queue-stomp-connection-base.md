---
"@spinajs/queue-stomp-transport": patch
---

Internal: the stompjs client lifecycle (boot, connect timeout, credentials, errors, readiness, dispose) moved from `StompQueueClient` to its new exported base class `StompConnection`. Subclasses keep every protected member and hook; no behaviour change.
