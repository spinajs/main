---
'@spinajs/queue': patch
'@spinajs/queue-templates-pdf': patch
---

The outbox relay records a failed publish also when the thrown value cannot be turned into text; until now the recording itself threw and the attempt was not counted. The text of a failure (`x-error`, `LastError` of an outbox row, the error of a render worker) comes from `errorMessage()` of `@spinajs/exceptions`. It is the same for an `Error` with a message, a text that is not empty and a number. In `x-error`, an `Error` without a message gives its class name (`PaymentFailed` for `class PaymentFailed extends Error {}`, where it was `Error`), and an empty text gives `string`. A thrown object that is not an `Error` gives its type, such as `[object Object]`, never its content.
