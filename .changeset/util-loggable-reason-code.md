---
"@spinajs/util": patch
---

`loggableReason()` names the error's `code` when the error has no message. A refused connection to a host with several addresses, `localhost` for example, is an `AggregateError` with an empty message: a log line read `AggregateError: ` and now reads `AggregateError: ECONNREFUSED`.
