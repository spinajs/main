---
"@spinajs/authz-verify": minor
---

`judgePolicyChange` takes its two settings from the caller only. **Breaking** for code written against an earlier build of v4: `onUndecided` and `timeoutMs` of `GuardOptions` are required, the function no longer repeats the defaults of `authz.verify`. The admin-write guard of `@spinajs/authz-orm` passes both, so an application that uses it changes nothing.

A `z3-solver` that is installed but misses a module of its own now fails with the error that names the module, it is no longer reported as not installed (`AZV090`).
