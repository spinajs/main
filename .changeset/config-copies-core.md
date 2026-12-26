---
'@spinajs/cache': major
'@spinajs/cache-http': major
'@spinajs/cache-redis': major
'@spinajs/configuration-aws-secretmanager-protocol': major
'@spinajs/configuration-db-source': major
'@spinajs/email': major
'@spinajs/fs': major
'@spinajs/fs-onedrive': major
'@spinajs/hooks': major
'@spinajs/http': major
'@spinajs/idempotency': major
'@spinajs/intl': major
'@spinajs/intl-http': major
'@spinajs/log': major
'@spinajs/orm': major
'@spinajs/queue': major
'@spinajs/templates-image': major
'@spinajs/templates-pdf': major
'@spinajs/templates-puppeteer': patch
'@spinajs/tracing': major
---

The shipped config files of these packages no longer repeat the defaults of their schemas. An app that imports the packages it uses gets the same configuration as before.

Migration: import a package before you read its keys; a package that is installed but not imported has no defaults any more. Do not import `lib/config/*.js` of a package for its defaults, read the loaded configuration. A package of your own that adds entries to `http.upload.middlewares`, `intl.locales` or `logger.file.retentionStrategies` in its config file now replaces the default list: repeat the default entries there.
