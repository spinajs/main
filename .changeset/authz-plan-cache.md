---
"@spinajs/authz": minor
---

`@spinajs/authz`: the `validUntil` of a `filter` access plan now also ends with the nested checks its models made in `listPlan()`, so a plan a long request reuses ends with them too.
