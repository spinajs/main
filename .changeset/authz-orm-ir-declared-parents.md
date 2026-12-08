---
"@spinajs/authz-orm": patch
---

`ormToIR` builds the parent relations of a class without declared parents from the parents of its table (`tableParents`), named after the class that declares them, as the column changelog logs them. Before, a parentless class of a tenant model (with only the derived tenant parent) emitted `parent` as its tenant column; when it registered first, the merged policy kept that definition with a conflict warning, and every permission inherited through `parent` stopped reaching the project and org of the rows. Decision replay names the relations of such columns the same way.
