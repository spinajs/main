---
"@spinajs/http": minor
---

From the 3.x merge-up: a production 500 body carries a fixed `detail`, the log keeps the message (#894); a malformed path answers 400, not 500 (#899); a server middleware without `Order` sorts as 0 (#916); a missing error template falls back instead of hanging (#940); `http.host` selects the listen address and the port is validated (#943); 422 and the other missing status codes have responses (#944); an `http.Static` entry can be switched off with `Enabled` (#952); the error reply logs by the status it answers, 401/404 at debug, other 4xx at warn (#1072).
