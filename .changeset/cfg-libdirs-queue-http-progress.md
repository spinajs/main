---
"@spinajs/queue-http-progress": patch
---

The package config builds its `system.dirs` entries with `packageLibDirs`, which adds the one-up search path (`../node_modules`) for a process that runs from an app or build folder.
