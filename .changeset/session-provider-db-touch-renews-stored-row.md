---
"@spinajs/session-provider-db": patch
---

`touch` now renews the session's lifetime from the stored row: the caller's `Expiration` and `Creation` no longer move it (an `AbsoluteExpiration` session was extended by a view with a later `Expiration`, and the `SlidingCappedExpiration` cap moved with a view's `Creation`). To set an expiration on purpose, `save` the session; to end it, revoke it. A stored row whose `Creation` is unreadable is no longer rewritten with the epoch; `touch` refuses it. A stored row whose `Data` does not decode makes `touch` throw, as `restore` does.
