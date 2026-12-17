---
"@spinajs/http": patch
---

From the 3.x merge-up (#1072): 401 and 404 are logged at debug, other 4xx at warn; 5xx stays error. Breaking: a refused request no longer writes an `error` line; an alert rule on `Error in controller` lines no longer fires for 4xx answers.
