---
"@spinajs/http": major
---

A request whose path a route serves, but not with the request's method, answers 405 Method Not Allowed with an `Allow` header (RFC 9110 §15.5.6), not 404. The `Allow` list is the one Express's automatic `OPTIONS` answer gives for the path (`GET, HEAD, POST`), so it discloses nothing `OPTIONS` did not. The body is a problem document (`title: "Method Not Allowed"`, `detail: "Method not allowed"`, the route's declared path as `instance`). A path no route serves with any method still answers 404. `major`: a caller that got 404 for a wrong method now gets 405.
