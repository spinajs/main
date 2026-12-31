---
"@spinajs/email": patch
---

`QueueService.consume()` now delivers `EmailSent` and `EmailSendFailed` to their subscribers. Before, each delivery failed before the callback ran, so an alert on a lost mail never fired. `SentAt` and `FailedAt` arrive as luxon `DateTime`. The constructor arguments of both classes are optional.
