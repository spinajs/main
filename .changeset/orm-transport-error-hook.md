---
"@spinajs/exceptions": minor
"@spinajs/orm": minor
"@spinajs/orm-mysql": patch
"@spinajs/orm-postgres": patch
"@spinajs/orm-sqlite": patch
---

A database driver names its own signs of a lost connection in one place, the protected method `isTransportError(err)` of `OrmDriver`. `isRetryableError(err)` asks it only when a retry is safe: never inside a transaction and never for a write whose answer was lost (`WriteOutcomeUnknown`). Before, each driver repeated these two checks; now a driver of your own gets them too. A driver that overrides `isRetryableError()` works as before. `@spinajs/exceptions` exports `someCause(err, test)`, which tests an error and the errors that it wraps (`inner` / `cause`).
