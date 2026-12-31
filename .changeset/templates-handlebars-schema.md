---
"@spinajs/templates-handlebars": patch
---

`templates.handlebars` is checked at boot by `HANDLEBARS_TEMPLATES_CONFIGURATION_SCHEMA`: a compile option of the wrong type fails the boot with `InvalidConfiguration`, and an unset section reads as `{}`.
