---
"@spinajs/authz-rbac": patch
---

`rule.put` checks the conditions of a rule with the condition parser of `@spinajs/authz` only. A refused condition answers with the `field` `rule.when`, `rule.resource` or `rule.subjects.when`; the place inside the condition is in the message (`rule.when: unexpected key "bogus" at .any[1]`), no longer in `field` (`rule.when.any.1`). The same conditions are refused as before, except that a key whose value is `undefined` counts as absent, as in JSON.
