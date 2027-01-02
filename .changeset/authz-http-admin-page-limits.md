---
"@spinajs/authz-http-admin": patch
---

The OpenAPI document of the admin lists states the page limits the server applies: `limit` is at least 1, and at most 100 for `GET /authz/holders`. A request outside them was refused with 400 before; the error now names the field `limit`.
