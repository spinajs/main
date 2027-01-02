---
"@spinajs/users": patch
---

`spinajs rbac:user-activate <user> <active>` takes only `true` or `false`, in lower case. Until now any other word, `yes` included, deactivated the user and ended their sessions.
