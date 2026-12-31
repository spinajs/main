---
"@spinajs/configuration": patch
---

A failed lookup of a reference such as `aws-secrets://prod/mail?versionStage=AWSCURRENT` is logged with the key, the error and the reference up to its `?`: `aws-secrets://prod/mail`.
