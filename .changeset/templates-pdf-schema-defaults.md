---
"@spinajs/templates-pdf": patch
---

`templates.pdf` is checked at boot by `PDF_TEMPLATES_CONFIGURATION_SCHEMA`, which fills the timeouts, port range, launch options and `options` an app leaves out; a bad value fails the boot with `InvalidConfiguration`.
