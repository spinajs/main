---
"@spinajs/configuration": patch
---

The `system` schema now checks `system.dirs.*`: each entry is a directory or a list of non-empty paths, and anything else fails the boot with `InvalidConfiguration`. `system.dirs.locales` and `system.dirs.migrations` are lists and default to `[]`.
