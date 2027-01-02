---
"@spinajs/authz-fs": major
---

Breaking: removing, copying, moving, renaming or zipping a folder is checked as `dir`, not `file`. A rule or policy limited to `file` does not cover a folder in these actions: name `dir` too.

- A rule or policy that refuses, and is limited to `file`, no longer refuses these actions on a folder. Review such rules before you upgrade.
- A grant that matches only `dir` now allows them on a folder, also `copy` onto a folder that exists.
- A role that names only `file` patterns needs a `dir` grant, such as `{ permission: 'fs:delete', on: [{ type: 'dir', id: 'documents:users/{principal.id}' }] }`, which now covers the folder itself.
- A destination that does not exist yet is still checked as `file`.

The message of a refusal of these actions names the path without `file` or `dir`, and without the reason code; `AccessDenied.decision` has both.
