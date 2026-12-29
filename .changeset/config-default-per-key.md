---
'@spinajs/authn': patch
'@spinajs/authn-local': patch
'@spinajs/authz-http': patch
'@spinajs/authz-orm': patch
'@spinajs/http': patch
'@spinajs/log': patch
'@spinajs/telemetry': patch
'@spinajs/templates-puppeteer': patch
'@spinajs/tracing': patch
---

The configuration schemas hold a default on each key. An app that sets one field of `http.cookie.options`, a limit of `authn.throttle`, the `tracing` sampler, the `telemetry` policies and permissions, the `logger` thresholds or the `args` of the Puppeteer renderer keeps the defaults of the other fields, also when the shipped config files are not loaded. `authn.local.pepper` without `secret` means no pepper (`null`), as with the shipped file. Files of `@spinajs/authz-orm` and `@spinajs/authz-http` that read `authz.orm.domain` and `authz.http.access.domain` import the schema with the default.
