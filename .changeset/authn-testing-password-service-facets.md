---
"@spinajs/authn-testing": major
---

The facets `A11/local`, `A13/local`, `A30/local` and `A32/local` are removed from the behaviour rules. Only the `PasswordService` of `@spinajs/authn-local` could run them, and its own tests check the same behaviour. The facets `store`, `core` and `http` of these rules stay.
