---
"@spinajs/configuration": patch
---

From the 3.x merge-up (#908): Breaking: config files no longer add a `__file__` key to each root section, so `Configuration.get('<section>')` no longer returns one, and a schema that limits the key names of a section (`propertyNames`) no longer fails the boot on it.
