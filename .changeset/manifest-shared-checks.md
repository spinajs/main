---
"@spinajs/manifest": patch
---

Internal: the check that a `package-roots` entry stays inside the app is written once, and JSON pointers are read with the helper of `@spinajs/util`.
