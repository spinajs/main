---
"@spinajs/queue": patch
---

A job instance passed to `QueueService.emit()` is persistent by default, like one sent with the static `QueueJob.emit()`, so a STOMP or AMQP broker no longer loses it at a restart. This covers `EmailService.sendDeferred()`, the authn mail job and `ctx.emit()` of a workflow. Set `Persistent = false` on the job to opt out.
