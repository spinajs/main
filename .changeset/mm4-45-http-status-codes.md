---
"@spinajs/http": minor
---

From the 3.x merge-up (#944): `HTTP_STATUS_CODE` gains the 30 standard 2xx to 5xx codes it lacked, among them `UNPROCESSABLE_CONTENT` (422) and `GONE` (410), so `{ StatusCode: 422 }` type-checks.
