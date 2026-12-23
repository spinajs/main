---
"@spinajs/templates-mjml": patch
---

`templates.mjml` is checked at boot by `MJML_TEMPLATES_CONFIGURATION_SCHEMA`: an MJML option of the wrong type or an unknown `validationLevel` fails the boot with `InvalidConfiguration`, and an unset section reads as `{}`.
