---
"@spinajs/configuration": minor
---

From the 3.x merge-up: a config file that cannot be loaded fails the boot with `InvalidConfiguration` naming the file (#902); the file sources no longer add `__file__` to the sections they load (#908); a refused configuration logs its violations (#913); coerced non-finite numbers are refused, and `findNonFinite` is exported (#917); the list form names the registered services too (#919); `chooseEnvironment()` tells which environment the configuration loads and why (#921).
