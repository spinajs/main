---
"@spinajs/configuration-aws-secretmanager-protocol": patch
---

`#json.path` on a secret or parameter that is not valid JSON no longer repeats the start of the value in the error and in the log. The message is now `Cannot extract '<path>': value is not valid JSON`.
