---
"@spinajs/authn-testing": major
---

The behaviour rule `A26` (role switch), the facet `A08/lifecycle` with the facet kind `lifecycle`, and the ports `roles` and `lifecycle` of `Harness` are removed. In SpinaJS only `@spinajs/authn-http` and `@spinajs/users` ran them, and their own tests check the same. A role switch or an account lifecycle of your own is no longer checked by the kit: test that a switch takes held roles only, and that a ban ends every session of the account. `FakeRoleSource` stays.
