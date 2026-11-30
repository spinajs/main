---
'@spinajs/configuration': patch
---

Checking a branch value (`checkBranchValues`, `check`, `setBranch`, a source branch or a provider's values) copies the objects on the way to its path, so a class instance of the shared tree above that path no longer receives the branch value or its coercion.
