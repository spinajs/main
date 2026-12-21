---
"@spinajs/users": minor
---

`USER_MODEL` is a typed DI token for the user model class. It wraps the same `RbacUserModel` key, so `asValue(RBAC_USER_MODEL, true)` registrations keep working, and `userModel()` reads the class through it.
