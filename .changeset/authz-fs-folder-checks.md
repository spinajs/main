---
"@spinajs/authz-fs": major
---

Removing, copying, moving, renaming or zipping a folder is checked as `dir`, not `file`. A role that names only `file` patterns needs a `dir` grant for these actions, such as `{ permission: 'fs:delete', on: [{ type: 'dir', id: 'documents:users/{principal.id}' }] }`, which now covers the folder itself. A destination that does not exist yet is still checked as `file`.
