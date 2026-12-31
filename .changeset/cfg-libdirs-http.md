---
"@spinajs/http": patch
---

The package config builds its `system.dirs` entries with `packageLibDirs` from `@spinajs/util`, which adds the one-up search path (`../node_modules`) for a process that runs from an app or build folder. The old builder listed the same path twice.
