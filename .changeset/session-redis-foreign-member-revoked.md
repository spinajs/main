---
"@spinajs/session-provider-redis": patch
---

A revocation or listing that meets an index-set member whose row names another principal (`Subject`, or `Impersonator` for the impersonator set) or another `ExternalKey` now deletes that row, without counting it, instead of only pruning the membership and leaving the row live. Only a write outside the store produces such a row. The protected `lookup()` returns these rows as `foreign` beside `rows` and `stale`.
