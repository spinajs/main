---
"@spinajs/configuration": patch
---

Removes `packageLibDirs`. Use `packageLibDirs` from `@spinajs/util`, which takes the package name without the `@spinajs/` scope: `packageLibDirs('my-package', 'cli')`.
