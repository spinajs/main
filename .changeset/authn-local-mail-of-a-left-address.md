---
"@spinajs/authn-local": patch
---

`LocalPasswordService.deliver()` reads the address again after it issued the secret. When the address changed meanwhile, the mail is dropped with a warning and its secret is spent. Before, a reset, invite, verify or code mail prepared during an address change could reach the old address with a secret issued after the change.
