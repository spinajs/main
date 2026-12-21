---
"@spinajs/users": minor
"@spinajs/users-http": patch
---

`loadUserAsSystem(uuid, reason, opts?)` reads a user through the application's user model as SYSTEM (`Metadata` populated unless `metadata: false`, soft-deleted users only with `withDeleted: true`); `runAsSystem()` and `isUserUuid()` are exported too. users' principal factories, resource adapter, metadata owner relation and lifecycle mail hook, and users-http's `@CurrentUser()`, metadata routes and created-row answer use it. `UserPrincipalFactory` now refuses an id that is not a uuid with `ResourceNotFound`, as any unknown user, instead of a validation error. `isUserUuid()` matches exactly, untrimmed, as `loadUserAsSystem()` does.
