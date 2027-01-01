---
"@spinajs/intl": patch
---

`JsonTranslationSource` and `JsTranslationSource` share one loop over the files of `system.dirs.locales`. The trace line of both is now `Found localisation file at <file>`.
