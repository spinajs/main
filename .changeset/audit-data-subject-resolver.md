---
"@spinajs/audit": minor
---

New port `DataSubjectResolver` and function `dataSubjectOf()`: when a recorded input names no `dataSubject`, the service asks the registered resolvers, in registration order, with the unmasked input and stamps the first answer, cut to the column width. Without a resolver nothing changes.

The built-in `security` trail now also hashes `dataSubject` (`SECURITY_HASH_PATHS`), so a person key a resolver names is never written in clear to the log store, which cannot be erased.
