---
"@spinajs/queue-stomp-transport": patch
---

A STOMP connection resolves its `credentialProvider` and the websocket factory under `STOMP_WEBSOCKET` from the container that built the client. One registered in a child container with `isolateSingletons: true` is used by the connections of that container; before, only the root container was asked. A plain `DI.child()` has no connections of its own: the root builds them. A provider registered in the root is built once more for each isolated child, so one that caches a token caches it per container. When the registry holds no factory under the token, the connect fails with `the websocket factory returned no socket`, where the default factory was used.
