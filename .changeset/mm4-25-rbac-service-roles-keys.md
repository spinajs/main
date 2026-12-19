---
"@spinajs/authz-rbac": patch
---

From the 3.x merge-up (#930): Breaking: `authz.rbac.serviceRoles` keys must be `<type>:<id>`; a bare id or a wildcard is refused at load.
