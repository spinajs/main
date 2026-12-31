---
"@spinajs/users-http": patch
---

The `409` of `POST /users` and `PATCH /users/:uuid` for a taken login or e-mail names the taken fields again: `parameter` holds one `{ instancePath, keyword: 'duplicate', params: { field }, message }` per field, as documented. The list was missing since error bodies became `application/problem+json`.
