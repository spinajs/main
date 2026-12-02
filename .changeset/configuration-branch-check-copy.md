---
'@spinajs/configuration': patch
---

Checking a branch value (`checkBranchValues`, `check`, `setBranch`, a source branch or a provider's values) copies the objects on the way to its path, so the value no longer lands in a class instance of the shared tree above that path, and a branch whose check cannot read such a copy is refused alone.
