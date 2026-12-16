---
"@spinajs/privacy": minor
---

Erasure: `privacy().erase({ type, id })` blanks, deletes and nullifies along the cascade plan, blanks the unshared outward rows and reports the shared ones. Keys are collected inside the capture read scope; the writes run as the caller in one transaction per connection. Blocked and unreachable plans, keyless models, NOT NULL columns without an erased value and history trails without audit erasure are refused before any write. A failure on one connection tells the `erased` listeners about the committed part before `ErasureFailed` is raised.
