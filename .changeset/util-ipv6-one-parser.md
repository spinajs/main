---
"@spinajs/util": patch
---

`parseCidr()` reads an IPv6 address with the function `throttleIp()` already used, instead of a second one. Results are the same.
