---
"@spinajs/http": patch
---

A bot verifier gets the socket address when `req.storage.realIp` is missing, not `req.ip`, which a client can set under Express's `trust proxy`.
