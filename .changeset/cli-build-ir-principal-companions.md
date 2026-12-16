---
"@spinajs/cli": patch
---

`spinajs build` records a policy IR whose principal section refuses companions (`companions: 'refuse'`, written by `authz:compile` for a domain with `authz.principals.companions: 'refuse'`). Until now it reported such a file as "not a policy IR", although the IR schema accepts it. Any other value of `companions` is still refused.
