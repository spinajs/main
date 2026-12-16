---
"@spinajs/privacy": minor
---

Subject export: `privacy().export({ type, id })` returns the whole rows of every step of the cascade plan and the unshared outward rows, minus `@Hidden` and `credential` columns, read inside the capture read scope. `PrivacyListener` and `SubjectExportContributor` are DI ports; `ErasureFailed` and the erasure report types are declared for the erasure that follows.
