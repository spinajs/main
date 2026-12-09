---
"@spinajs/authz-orm": patch
---

`ormToIR` builds the parent relations of a class without declared parents from the parents of its table (`tableParents`), named after the class that declares them, as the column changelog logs them. Before, a parentless class of a tenant model (with only the derived tenant parent) emitted `parent` as its tenant column; when its fragment came first (`compileDomainPolicy` orders them by class name), the merged policy kept that definition with a conflict warning, and every permission inherited through `parent` stopped reaching the project and org of the rows. Decision replay names the relations of such columns the same way. A class without parents on a table where another class declares `@Parent` now emits that `parent` too, and a derived parent on a column another class of the table declares as another type makes `ormToIR` throw `AuthzConfigError` instead of compiling a conflict. The policy hash changes for such applications.
