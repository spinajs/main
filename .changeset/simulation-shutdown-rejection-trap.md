---
"@spinajs/simulation": patch
---

`simulate()` keeps its unhandled-rejection trap installed for one macrotask after shutdown, so a `SimCrash` that dead work re-raises while the system disposes is caught instead of reaching the process.
