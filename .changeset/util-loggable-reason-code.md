---
"@spinajs/util": patch
---

`loggableReason()` names the reason for every address when a host with several refuses. A refused connection to a host with several addresses, `localhost` for example, is an `AggregateError` with an empty message: a log line read `AggregateError: ` and now reads `AggregateError: connect ECONNREFUSED ::1:4318; connect ECONNREFUSED 127.0.0.1:4318`.
