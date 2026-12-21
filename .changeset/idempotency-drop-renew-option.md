---
'@spinajs/idempotency': major
---

`IdempotencyLeasesOptions.renew` is removed: every lease renews while its handle is open. Only the removed 3.x socket stores turned renewal off.
