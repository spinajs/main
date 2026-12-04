---
"@spinajs/session-provider-redis": patch
---

`RedisSessionStore.touch()` renews from the stored row again. A merge had brought back the earlier `touch()`, which renewed the caller's view: a view with a later `Expiration` extended an `AbsoluteExpiration` session, a view's `Creation` moved the `SlidingCappedExpiration` cap, a pending touch without `Expiration` removed the row's expiration, and a row with an unreadable stored `Creation` was renewed. The caller's session again supplies only `Data`.
