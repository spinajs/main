---
"@spinajs/privacy": patch
---

Retention refuses a delete whose inward keys lie outside the run, before any write, with a `PrivacyConfigError` that names the referencing key. On the global run that is a tenant model referencing a global model: the global run reads no tenant's rows, and the model failed with a tenancy error on every run. Inside a tenant it is a global model referencing a tenant model: its keys can name other tenants' rows, which the tenant run nullified. Erasure already refuses this shape.
