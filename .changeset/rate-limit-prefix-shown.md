---
"@spinajs/http": patch
---

The refusal of an `http.throttle.ipv6Prefix` that is not an integer in 16..128 names the value as it was configured (`{"bits":64}`, `"48"`) instead of `[object Object]` or an unquoted string.
