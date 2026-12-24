---
"@spinajs/authz-rebac": patch
---

`authz.rebac.namespaces.<type>.permissions` accepts the object forms of a rewrite (`tupleToUserset`, `union`, `intersection`, `exclusion`). The configuration check deleted their key, so the boot failed with `InvalidConfiguration`. A rewrite with two forms, such as `{ union, computed }`, is now refused; it was cut down to one of them.
