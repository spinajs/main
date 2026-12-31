---
"@spinajs/authn-session": patch
---

`decodeSessionData()` reads session data that the driver has already parsed (a MySQL `json` column) with the same code as text, with the same result. The second reader is removed.
