---
"@spinajs/compiler": patch
---

One lookup finds the package of a file, and every dependency fragment is read through the reader that checks its manifest version and schema. A dependency fragment that does not validate no longer supplies access-resource types, tenant models or socket contract ids, as it already supplied no inherited routes; a `package.json` that is not JSON no longer stops the build.
