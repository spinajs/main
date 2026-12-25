---
"@spinajs/fs-onedrive": patch
---

The package no longer installs `archiver`, `lodash` and `uuid`, which it did not use. An application that imports one of them itself declares it itself.
