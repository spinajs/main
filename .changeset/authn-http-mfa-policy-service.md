---
"@spinajs/authn-http": patch
---

The MFA routes and the login answers look up the policy of `authn.mfa.policy.service` with `resolveNamedService` of `@spinajs/configuration`, as the MFA guards do. An unknown name is the same `InvalidOption`; its text now lists the registered names.
