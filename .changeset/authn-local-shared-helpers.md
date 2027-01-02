---
"@spinajs/authn-local": major
---

`Argon2PasswordHasher`, the two login strategies, `HibpPasswordBlocklist` and the secret of verify mails use the helpers of `@spinajs/util` and `@spinajs/exceptions` instead of copies. Stored values, answers and the links of verify mails do not change; a link with wrong characters or padding added to its secret is now always invalid.

**Breaking:** `dummy` of `Argon2PasswordHasher`, which is protected, is a property that holds the function. A subclass cannot override it as a method any more.
