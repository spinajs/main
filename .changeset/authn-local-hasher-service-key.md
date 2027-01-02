---
"@spinajs/authn-local": major
"@spinajs/authz-convert": patch
---

**Breaking:** The configuration key `authn.local.hasher.service` is gone. No code read it, and the schema refuses it now: delete it from your configuration. To use your own hasher, register it: `DI.register(MyHasher).as(PasswordHasher)`. `spinajs-authz-convert` no longer writes the key; delete it from files that an earlier version wrote.

`pepperInput()`, `formatStored()`, `verifyLegacy()` and `LEGACY_HASH_KINDS` are no longer exported. `Argon2PasswordHasher` covers them: `hashWith()` makes a stored value under a pepper you choose, and `verify()` checks a bcrypt or PBKDF2 hash whose format `authn.local.legacyHashes` lists.
