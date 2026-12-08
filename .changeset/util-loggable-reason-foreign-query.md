---
"@spinajs/util": patch
---

`loggableReason()` masks the query values and the fragment of any URL the message quotes, not only its userinfo: `POST https://idp/token?access_token=abc&x=1 failed` is logged as `POST https://idp/token?access_token=***&x=*** failed`. Parameter names stay readable; a parameter without a value is masked whole.
