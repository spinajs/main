---
"@spinajs/users": patch
---

`spinajs rbac:user-ban <user> <ban> [duration]` refuses a value it does not understand. Until now `yes` removed the ban, and `2h` banned for 2 minutes. `ban` is now `true` or `false` in lower case, and `duration` a whole number of minutes above 0.
