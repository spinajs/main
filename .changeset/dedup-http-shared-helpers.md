---
"@spinajs/http": major
---

`parseCidr`, `cidrMatcher` and `ICidr` are no longer exported: import them from `@spinajs/util`. The package uses the shared `isThenable`, `noop`, `isValidDate`, `omitUndefined`, `onceAsync` and `isCrash` helpers instead of local copies; no other behaviour change.
