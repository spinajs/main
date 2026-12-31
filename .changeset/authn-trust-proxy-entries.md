---
"@spinajs/authn": patch
---

The schema of `authn.http.trustProxy` accepts only addresses, CIDRs and the names `loopback`, `linklocal` and `uniquelocal` as list entries, so a bad entry fails when the configuration loads and not only when `RealIp` is built.
