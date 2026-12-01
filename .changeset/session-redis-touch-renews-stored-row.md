---
"@spinajs/session-provider-redis": patch
---

`touch` now renews the session's lifetime from the stored row: the caller's `Expiration` and `Creation` no longer move it (an `AbsoluteExpiration` session was extended by a view with a later `Expiration`, and the `SlidingCappedExpiration` cap moved with a view's `Creation`). To set an expiration on purpose, `save` the session; to end it, revoke it.

A row whose stored `Creation` is not a valid instant is no longer renewed: `touch` returns `false` and writes nothing (under `SlidingCappedExpiration` such a row was rewritten without an expiration and never ended).
