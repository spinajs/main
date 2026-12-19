---
"@spinajs/http-swagger": minor
---

From the 3.x merge-up (#792): a header, query, path or cookie description given to `registerOpenApiParamType` may name a `contentType`, and orm-http's aggregate argument uses it, so it is documented as one JSON value under `content`, with its limits.
