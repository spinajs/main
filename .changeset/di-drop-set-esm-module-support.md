---
"@spinajs/di": major
---

`DI.setESMModuleSupport()`, a deprecated no-op since 4.0, is removed together with the `'__esmMode__'` value it registered: delete the call (`spinajs upgrade --to 4` removes it).
