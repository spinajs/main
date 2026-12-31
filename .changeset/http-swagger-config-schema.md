---
"@spinajs/http-swagger": patch
---

`http.swagger` now has a configuration schema (`HTTP_SWAGGER_CONFIGURATION_SCHEMA`) that fills its defaults and fails the boot on a bad value; `http.swagger.enabled` must be a boolean (`'false'`, `0` and `null` read as `false`).
