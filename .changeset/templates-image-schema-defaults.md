---
"@spinajs/templates-image": patch
---

`templates.image` is checked at boot by `IMAGE_TEMPLATES_CONFIGURATION_SCHEMA`, which fills the timeouts, port range, launch options and `debug.close` an app leaves out; a bad value fails the boot with `InvalidConfiguration`.
