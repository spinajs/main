---
"@spinajs/email-verification": patch
---

Uses the shared `readCappedText` from `@spinajs/util`, `errorCode` from `@spinajs/exceptions` and `sleep` from `@spinajs/util` instead of local copies; no behaviour change (a failing stream cancel after an oversized body no longer replaces `ResponseTooLarge`, as before).
