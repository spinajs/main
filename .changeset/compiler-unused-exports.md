---
"@spinajs/compiler": patch
---

Internal modules of the compiler export only what other modules of the compiler or its tests import; an unused constant is deleted.
