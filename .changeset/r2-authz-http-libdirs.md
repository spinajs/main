---
"@spinajs/authz-http": patch
---

The shipped `system.dirs.controllers` is built with `packageLibDirs`: the parent folder's `node_modules` is listed also when the package is not there (logged at debug). `dirWithParent` is removed from the config file.
