---
"@spinajs/authn": patch
---

`DefaultMfaPolicy` logs a warning on `authn-mfa` when the roles for `authn.mfa.policy.forceForRoles` cannot be read. The login must then pass a second factor, as before, and the line names the class of the error.
