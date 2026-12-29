---
"@spinajs/cli": patch
---

A `spinajs` command whose optional package is installed but misses one of its own dependencies now fails with the name of that dependency, instead of asking to install the package that is there. `manifest:diff` no longer skips the permission matrix in that case.
