---
"@spinajs/http": patch
---

From the 3.x merge-up (#1072): Breaking: `Response.execute()` answers with the `statusCode` getter, so a subclass that overrides it answers that status, and a `CodedHttpExceptionResponse` reports the status its exception carries (an `onAfter` hook read 500 for a coded 409 before).
