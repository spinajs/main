---
"@spinajs/http-swagger": patch
---

Breaking: from the 3.x merge-up (#953), with `http.swagger.enabled: false` the docs controller and its static folders are not mounted, so `/docs/`, `/docs/swagger.json`, `/docs/ui` and `/docs/static` reach the app's 404 handler instead of the JSON 404 and the served files; a missing swagger-ui-dist is named once at start.
