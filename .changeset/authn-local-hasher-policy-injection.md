---
"@spinajs/authn-local": major
---

**Breaking:** `Argon2PasswordHasher`, `LocalPasswordPolicy` and `HibpPasswordBlocklist` read their settings from the configuration only. Their constructors take no argument. `Argon2PasswordHasherOptions`, `LocalPasswordPolicyOptions`, `HibpPasswordBlocklistOptions`, `AUTHN_LOCAL_DEFAULTS`, `defaultMaxConcurrent` and the type `AuditLog` are gone.

- Resolve the class instead of `new Argon2PasswordHasher({ ... })`, also in a migration script: `await DI.resolve(Argon2PasswordHasher)`. `maxConcurrent` and `maxQueue` are `authn.local.hasher.maxConcurrent` and `authn.local.hasher.maxQueue`, and the other options have the same names under `authn.local`. Run the script as a CLI command, so that the configuration is loaded.
- In a test, give `createTestApp()` of `@spinajs/testing` the `authn.local` values you need.
- `LocalPasswordPolicy` took a blocklist instance. Register the class for `PasswordBlocklist` and name it in `authn.local.policy.blocklist`.
- A subclass reads the injected properties instead of the accessors that are gone: `Url`, `TimeoutMs` and `Log` of `HibpPasswordBlocklist`, and `Similarity` of `LocalPasswordPolicy`.
- Read a default of `authn.local` from the configuration, or from `AUTHN_LOCAL_CONFIGURATION_SCHEMA`. For `AuditLog` use `Pick<Log, 'warn'>` of `@spinajs/log-common`.
