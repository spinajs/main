---
'@spinajs/audit-authn': major
'@spinajs/audit-fs': major
'@spinajs/audit-http': major
'@spinajs/audit-orm': major
'@spinajs/audit-scheduler': major
'@spinajs/orm-history': major
'@spinajs/orm-threading': major
'@spinajs/privacy': major
'@spinajs/replay': major
'@spinajs/tenancy': major
'@spinajs/tenancy-orm': major
---

The shipped config files of these packages no longer repeat the defaults of their schemas. An app that imports the packages it uses gets the same configuration as before.

Migration: import a package before you read its keys; a package that is installed but not imported has no defaults any more. Do not import `lib/config/*.js` of a package for its defaults, read the loaded configuration. A package of your own that adds entries to `audit.http.redact` in its config file now replaces the shipped list, so secrets the list named are recorded unless you repeat `password`, `token`, `secret`, `authorization`, `cookie` and `card` there. The same goes for `audit.scheduler.actions`, `audit.scheduler.runs.events`, `.schedules` and `.exclude`, and `tenancy.http.resolvers`.
