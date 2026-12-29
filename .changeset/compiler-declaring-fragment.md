---
'@spinajs/compiler': patch
---

The extractors of cacheable, tenant and access-controlled models and of personal data read the fragment of a dependency through one function, once per installed
copy. What they record does not change.
