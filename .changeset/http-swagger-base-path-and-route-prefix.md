---
"@spinajs/http-swagger": major
---

Breaking: with both `http.swagger.basePath` (`gw`) and `http.controllers.route.prefix` (`api`) set, the document built without a manifest lists `/gw/api/...`, as the one built from the manifest does; before, it left the route prefix out. With a manifest, `basePath: 'gw'` gives `/gw/...`, not `gw/...`, which is not a valid OpenAPI path.

Migration: an app whose `basePath` repeats the route prefix must set one of the two only. Remove `http.swagger.basePath` and keep `http.controllers.route.prefix`.
