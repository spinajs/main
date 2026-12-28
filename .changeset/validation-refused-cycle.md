---
"@spinajs/validation": patch
---

When two manifest schemas reference each other and one of them also references a schema that cannot be used, both are refused, as the documentation says. Before, one of them could look usable, and a request that filled its reference failed with `TypeError: wrapper1.validate is not a function` and status 500. In mode `prefer` an argument of such a type is then no longer checked, and an error is logged at start; correct the schema it references.
