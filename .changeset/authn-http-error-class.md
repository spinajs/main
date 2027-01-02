---
"@spinajs/authn-http": patch
---

The warnings of a failed login code, password reset and MFA challenge name the class of the error with `errorClassOf` of `@spinajs/exceptions`. An error class that sets no `name` is logged with its own name instead of `Error`.
