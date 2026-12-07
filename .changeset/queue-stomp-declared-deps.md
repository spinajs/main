---
"@spinajs/queue-stomp-transport": patch
---

Declares `lodash` and `luxon`, which the transport imports, as dependencies. An application whose installer does not hoist them (pnpm, a non-hoisted workspace) no longer fails to load the transport.
