---
"@spinajs/authn-session": patch
---

A JS `Date` in the session data comes back as a `Date` from the db, Redis and DynamoDB stores instead of an ISO string. Sessions already stored still load; a `Date` they hold stays a string.
