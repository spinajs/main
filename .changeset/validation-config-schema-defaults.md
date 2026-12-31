---
"@spinajs/validation": patch
---

The `validation` schema now holds the defaults of the package config (`allErrors`, `removeAdditional`, `useDefaults`, `coerceTypes`, `messages`, `strict.idPrefixes`), so a configuration without the package config file gets the same validator options as one with it.
