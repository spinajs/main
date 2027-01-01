---
"@spinajs/authz-rbac": patch
---

The policy IR applies a `threshold` rule to every permission its globs match, as the engine does. For an application with such a rule, the IR answers "unknown" there in place of "allow", in `authz:verify` and in the decision replay. A rule with `resourceTypes` no longer makes permissions of other types "unknown". The hash of the policy changes once for an application with a rule of either kind.
