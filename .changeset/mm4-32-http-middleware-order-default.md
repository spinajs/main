---
"@spinajs/http": patch
---

From the 3.x merge-up (#916): Breaking: a ServerMiddleware without Order sorts as 0 (before cookie and body parsing, the CSRF guard and authentication; it used to run after the framework's middlewares).
