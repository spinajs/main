---
"@spinajs/privacy": patch
---

`forgetAudit` refuses a dry-run report and a report whose subject step did not commit, with a `PrivacyConfigError` that says to rerun the erasure, and tells no listener. Replaying such a report let an audit listener forget the history of a person whose rows were still there.
