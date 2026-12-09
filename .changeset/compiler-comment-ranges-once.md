---
"@spinajs/compiler": patch
---

The build reads the `//` comments of each file once for the authz and tenancy ignore comments, not once per section. No output changes.
