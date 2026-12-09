---
"@spinajs/queue-amqp-transport": patch
---

Declares `lodash`, which the transport imports, as a dependency. An application whose installer does not hoist it (pnpm, a non-hoisted workspace) no longer fails to load the transport.
