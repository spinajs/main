---
"@spinajs/http": patch
---

An error thrown by the handler of an `SseResponse` is logged, and in production the `stream-error` event carries `Internal server error` in place of the message of an error that would answer 500.
