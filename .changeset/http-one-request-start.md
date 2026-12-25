---
"@spinajs/http": major
---

Breaking: `HttpServer` sets `req.storage.responseStart` once, when it takes the request, and the access log, the slow request warning, `Server-Timing`, the perf rollup and `x-response-time` all count from it. Their times now include `http.middlewares` and the server middlewares before Order 2, such as CORS, compression and cookies. `AccessLog`, `SlowRequestWarning` and `ResponseTime` have no `onBefore` any more.

Migration: raise `http.slowRequest.thresholdMs` when slow middlewares of your own run before Order 2. A subclass of one of the three classes must not call `super.onBefore()`.
