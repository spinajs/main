---
"@spinajs/http-swagger": patch
---

From the 3.x merge-up (#915): Breaking: /docs and the OpenAPI spec are declared public, so authz-http's unguarded-route check accepts them; set `http.swagger.enabled: false` where the docs must not be served.
