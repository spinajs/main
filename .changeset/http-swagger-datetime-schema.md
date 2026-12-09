---
'@spinajs/http-swagger': patch
---

A luxon `DateTime` is documented as `{ "type": "string", "format": "date-time" }` instead of an object named `DateTime`: query, path and body arguments typed `DateTime`, a `@param {DateTime}` or `@returns {DateTime}` tag, a declared `DateTime` return type, and a `DateTime` property of a returned type. A generated client now sends and reads ISO text, as the hydrator and luxon's `toJSON()` use it.
