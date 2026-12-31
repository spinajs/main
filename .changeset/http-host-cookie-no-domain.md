---
"@spinajs/http": patch
---

A response cookie whose name starts with `__Host-` is sent without `Domain`, also when `http.cookie.options.domain` is set. Browsers refuse such a cookie with a `Domain`, so with that setting the production session cookie `__Host-ssid` was not stored. Other cookies keep the configured domain.
