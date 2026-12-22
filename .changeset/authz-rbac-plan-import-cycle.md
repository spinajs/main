---
'@spinajs/authz-rbac': patch
---

Breaks the import cycle between the list plan, the row-security plan and the model. The helper `intersect`, exported by accident, is no longer public.
