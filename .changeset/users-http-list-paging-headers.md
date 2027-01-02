---
"@spinajs/users-http": minor
---

GET /users also sends Content-Range and Link; the body and X-Total-Count are unchanged. With a generated client the call resolves to `{ items, total }` instead of the array.
