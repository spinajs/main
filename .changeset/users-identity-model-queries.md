---
"@spinajs/users": patch
---

The single-statement writes of `EmailVerifiedAt`, `PasswordSetAt` and `IsActive` (an activated invite, `deactivate()`) and of a pending email change go through the `User` and `UserMetadata` models instead of raw statements on the connection. Write observers, bulk update hooks and the history of these models now see them.
