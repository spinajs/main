---
"@spinajs/http": patch
---

A JSON body with an own key `__proto__`, at any depth, is answered with 400. This covers every type of `http.bodyParsers.json.type` and the paths of `http.bodyLimits`. An `express.json()` of the application in `http.middlewares` parses as before.
