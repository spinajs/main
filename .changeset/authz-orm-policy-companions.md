---
"@spinajs/authz-orm": minor
---

`compileDomainPolicy` records the domain's `authz.principals.companions: 'refuse'` in the policy IR (`principal.companions`), so `authz:compile` and the policy hash show it and `@spinajs/authz-verify` can read `principal.type` as the principal's own type there. A booted domain records the setting its service booted with. A domain that allows companions compiles as before.
