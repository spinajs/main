---
"@spinajs/authn-testing": major
---

The facets `A11/local`, `A13/local`, `A30/local` and `A32/local` are removed from the behaviour rules. In SpinaJS only `LocalPasswordService` of `@spinajs/authn-local` ran them, and its own tests check the same behaviour. A `PasswordService` of your own is no longer checked by the kit: extend `LocalPasswordService`, or test these cases in your application with `createTestAuthn` of `@spinajs/authn-testing/core`. The facets `store`, `core` and `http` of these rules stay.
