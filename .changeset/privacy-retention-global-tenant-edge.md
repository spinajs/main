---
"@spinajs/privacy": patch
---

Retention refuses to delete the rows of a global model that a tenant model references: the global run reads no tenant's rows, so the model now fails with a `PrivacyConfigError` that names the tenant model's key, before any write, instead of a tenancy error on every run.
