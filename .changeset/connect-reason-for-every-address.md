---
"@spinajs/exceptions": minor
"@spinajs/queue-amqp-transport": patch
"@spinajs/queue-stomp-transport": patch
---

`errorMessage()`, and with it `describeError()`, gives the messages of the errors inside an `AggregateError` that has no message of its own, joined with `; `. Node reports a refused connection to a name with several addresses this way.

A STOMP connection to a broker that is down on `localhost` now fails with `connect ECONNREFUSED ::1:61614; connect ECONNREFUSED 127.0.0.1:61614 ( ECONNREFUSED )` instead of `event 'error'`.
