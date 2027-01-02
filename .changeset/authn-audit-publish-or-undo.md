---
'@spinajs/authn': minor
---

`AuthnAudit.publishOrUndo(ctx, events, undo)` publishes the events of a change that hands something out, and takes the change back when a blocking listener stops one of them. `AuthnAudit.publishThrottled(ctx, who)` publishes the `throttle.block` event. A session that cannot be revoked after a stopped announcement is now logged as `AuthnAudit: a change whose event was stopped could not be undone`.
