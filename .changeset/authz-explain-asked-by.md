---
"@spinajs/authz": minor
---

`explain()` is no longer audited as a denial: a denied explain writes one `explain` entry carrying the deny code, not a `deny` entry beside it. `AuthzService.explain(req, { askedBy })` names who asked for the explanation: the `explain` entry's `principal` is the caller and the new optional `subject` of `DecisionAudit.record` is the principal explained. `LogDecisionAudit` prints `subject`. A custom `DecisionAudit` receives `subject` and should store it.
