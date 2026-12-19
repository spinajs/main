---
"@spinajs/http": patch
---

From the 3.x merge-up (#1072): Breaking: a refused request no longer writes an `error` line, since 401 and 404 are logged at debug and other 4xx at warn while 5xx stays error, so an alert rule on `Error in controller` lines no longer fires for 4xx answers.
