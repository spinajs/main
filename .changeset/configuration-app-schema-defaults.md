---
"@spinajs/configuration": patch
---

The `app` section is checked by a schema (`APP_CONFIGURATION_SCHEMA`: `name` and `version` are strings, `'spinajs'` and `'1.0.0'` by default, other keys stay), and `system.usage.enabled` and `system.manifest` take their defaults from the system schema instead of code literals.
