---
"@spinajs/authn-local": major
---

`Argon2PasswordHasher`, the two login strategies and `HibpPasswordBlocklist` use the helpers of `@spinajs/util` and `@spinajs/exceptions` instead of copies. Stored values and answers do not change.

**Breaking:** `dummy` of `Argon2PasswordHasher`, which is protected, is a property that holds the function. A subclass cannot override it as a method any more.
