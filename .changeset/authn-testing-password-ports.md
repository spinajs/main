---
"@spinajs/authn-testing": major
---

`Harness` loses the ports `password` and `passwordStore`, `storedHash` is removed, and `ConfigOverrides` keeps only `reset.revokeTokens` of `authn.local`: no behaviour rule uses the rest any more. A test that checks a password service builds the login service with `createTestAuthn` of `@spinajs/authn-testing/core`.
