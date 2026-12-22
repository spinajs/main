---
"@spinajs/scheduler-http": major
---

`compact` is no longer exported: import `omitUndefined` from `@spinajs/util`. The package uses the shared `omitUndefined` and `packageLibDir` helpers instead of local copies; no other behaviour change.
