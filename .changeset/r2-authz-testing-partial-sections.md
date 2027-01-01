---
"@spinajs/authz-testing": patch
---

`TestConfiguration` fills what a section set in part leaves out with the defaults of the registered configuration schemas, also in map entries and list rows, as the real configuration does after validation. A key a test set always wins. The `config` of `fakeModelInitContext` reads those defaults too.
