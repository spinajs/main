---
"@spinajs/configuration": patch
---

The `app` section is checked by a schema (`APP_CONFIGURATION_SCHEMA`: `name` and `version` are strings, `'spinajs'` and `'1.0.0'` by default, other keys stay), the `configuration.isDevelopment` / `isLocal` / `isProduction` flags by `ENVIRONMENT_CONFIGURATION_SCHEMA` (booleans; a non-boolean override fails the boot), and `system.usage.enabled` and `system.manifest` take their defaults from the system schema instead of code literals.
