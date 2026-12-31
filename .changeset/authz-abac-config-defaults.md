---
"@spinajs/authz-abac": patch
---

The package config now ships the `authz.abac` defaults (`stores`, `policies`, `cache.policiesCheckSeconds`), and the schema fills `cache.policiesCheckSeconds` (60) when `authz.abac.cache` is unset.
