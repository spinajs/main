---
"@spinajs/authz-abac": patch
---

`policy.put` refuses a policy with a resource type that a permission it names is not checked on (`invalid_command`, field `policy.resourceTypes`). Before, such a policy was stored, matched nothing for that type, and the next start of the domain was refused. A policy that names its permissions with a glob, and the type `$global`, are accepted as at boot. A policy stored earlier still stops the start: correct or delete its row in `authz_policy`.
