---
'@spinajs/email-verification': major
'@spinajs/email-verification-orm': patch
'@spinajs/http-socket': major
'@spinajs/http-swagger': major
'@spinajs/scheduler': major
'@spinajs/scheduler-http': major
'@spinajs/teams': major
'@spinajs/teams-http': major
'@spinajs/telemetry': major
'@spinajs/telemetry-otel': major
'@spinajs/users': major
'@spinajs/users-http': major
'@spinajs/workflow': major
---

The shipped config files of these packages no longer repeat the defaults of their schemas. An app that imports the packages it uses gets the same configuration as before.

Migration: import a package before you read its keys; a package that is installed but not imported has no defaults any more. Do not import `lib/config/*.js` of a package for its defaults, read the loaded configuration. A package of your own that adds entries to `http.socket.transports` or `telemetry.buckets` in its config file now replaces the default list: repeat the default entries there. When you set only a part of `teams.http.rateLimit.<name>` or `users.http.rateLimit.<name>`, `configuration.get()` returns only that part. The route still takes the rest from its default, so the limit is the same.
