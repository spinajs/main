---
"@spinajs/privacy": patch
---

`forgetAudit` refuses a report whose subject step does not hold the key of the person it names (for example `users:43` with the step of `users:42`, or a step without `keys`), as `privacy:forget-audit` already does: an edited or hand-written report would forget another person's audit history.
