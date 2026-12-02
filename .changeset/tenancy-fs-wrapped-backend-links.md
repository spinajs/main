---
'@spinajs/tenancy': patch
---

`@spinajs/tenancy/fs`: the symbolic-link check and the upload-source check of `fsTenant` also run when its backend or a dedicated provider is a wrapper (a pass-through, a read-only provider) on a local provider: they look at the local provider below it. A link planted below one tenant's root no longer leads into another tenant's files on such a backend.
