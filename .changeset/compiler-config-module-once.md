---
"@spinajs/compiler": patch
---

The manifest lists a configuration schema once per package, also when the package registers it both at import and in a Bootstrapper. `spinajs generate:config-types` no longer writes the paths of such a module twice.
