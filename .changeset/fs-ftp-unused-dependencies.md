---
"@spinajs/fs-ftp": patch
---

The package no longer installs `lodash`, which it did not use. An application that imports it itself declares it itself.
