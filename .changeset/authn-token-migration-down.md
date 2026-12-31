---
"@spinajs/authn-token": patch
---

Reverting the rotation and tenant migrations drops the columns they added; the tenant one fails while tokens bound to a tenant exist.
