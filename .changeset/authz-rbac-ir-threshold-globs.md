---
"@spinajs/authz-rbac": patch
---

The policy IR applies a `threshold` rule to every permission its globs match, as the engine does. Before, only a permission written out in `permissions` was. For an application with such a rule, the IR answers "unknown" there in place of "allow", in `authz:verify` and in the decision replay, and the hash of the policy changes once.
