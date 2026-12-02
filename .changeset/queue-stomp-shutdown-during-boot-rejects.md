---
"@spinajs/queue-stomp-transport": patch
---

A container shutdown during boot now reaches a STOMP connection that is still connecting. The shipped factory disposes the client when the container emits `di.dispose` (as `DI.dispose()` does) before its first connect settles. The boot then rejects with `UnexpectedServerError("Queue connection <name> was disposed before it connected")` and the client never connects after the shutdown. Before, the boot stayed pending, or connected after the shutdown and kept the process alive. A boot started without a rejection handler now sees that error as an unhandled rejection (with `@spinajs/log`: a `fatal` log and exit code 1); a shutdown through `onShutdown()` of `@spinajs/util` still exits with code 0.
