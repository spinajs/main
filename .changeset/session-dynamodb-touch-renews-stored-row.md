---
"@spinajs/session-provider-dynamodb": patch
---

`touch` now renews the session's lifetime from the stored row: the caller's `Expiration` and `Creation` no longer move it (an `AbsoluteExpiration` session was extended by a view with a later `Expiration`, and the `SlidingCappedExpiration` cap moved with a view's `Creation`). To set an expiration on purpose, `save` the session; to end it, revoke it.

`touch` now reads the stored item with one strongly consistent `GetItem` before its conditional `UpdateItem`: one more read per touch (one read capacity unit per 4 KB of item). A row whose stored `Creation` is missing or is not an ISO instant is no longer renewed: `touch` returns `false` and writes nothing.
