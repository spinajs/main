---
"@spinajs/http": patch
---

`http.server.listening` is emitted once when `HttpServer.start()` succeeds after an earlier `start()` failed, for example on a busy port. Before, every failed try added one more event and one more `Server started` line.
