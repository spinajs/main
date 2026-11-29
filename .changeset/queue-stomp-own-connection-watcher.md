---
"@spinajs/queue-stomp-transport": patch
---

A process that disposes a STOMP connection now ends at once instead of up to `connectionTimeout` (10 s by default) later. `stompjs` 6.1.2 armed a ref'd `connectionTimeout` timer before each socket and its `deactivate()` never cleared it, so a CLI command or a test run without `--exit` waited about 10 s after a failed boot, after a `dispose()` during a reconnect loop, or after a `dispose()` while a socket was still connecting. The transport now enforces `connectionTimeout` itself with an unref'd timer, cleared on connect, when the first connect settles and in `dispose()`. When a half-open connect times out does not change: the timer is armed at the same moment, after the same time, and gives the same rejection and log line. The only visible difference for an extender: `client.connectionTimeout` reads `0` after `resolve()` has taken it (`createClient()` still receives the configured value).
