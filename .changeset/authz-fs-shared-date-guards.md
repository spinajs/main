---
"@spinajs/authz-fs": patch
---

Date checks in the middleware clock, ACL expiry and signed-URL lifetime use the shared `isValidDate` and `toEpochMs` helpers instead of local `instanceof Date` checks; a valid Date from another realm is now accepted.
