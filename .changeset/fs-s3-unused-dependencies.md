---
"@spinajs/fs-s3": patch
---

The package no longer installs `@aws-sdk/util-utf8-browser` and `lodash`, which it did not use. An application that imports one of them itself declares it itself.
