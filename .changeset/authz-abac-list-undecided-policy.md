---
"@spinajs/authz-abac": patch
---

A list no longer fails when a policy reads an attribute the principal does not have: a permit is skipped and a deny holds, as in a check. Before, the whole list came back empty with a `model_error`, also when another policy or model permitted it.
