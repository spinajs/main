---
"@spinajs/templates-pug": patch
---

`templates.pug` is checked at boot by `PUG_TEMPLATES_CONFIGURATION_SCHEMA`: a common pug option of the wrong type fails the boot with `InvalidConfiguration`, and an unset section reads as `{}`.
