---
"@spinajs/configuration": minor
---

`@AutoinjectNamedServices` and `resolveNamedServices()` build a class that has an `@OptionsSchema` with its configuration entry: checked, with defaults, as the first constructor argument. One `@NewInstance()` class can now serve several entries of a list. A class without an options schema and a factory are built as before.

The error for an unknown `service` tells to set it to one of the registered names.
