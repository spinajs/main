---
'@spinajs/authn': major
'@spinajs/authn-http': major
'@spinajs/authn-local': major
'@spinajs/authn-session': major
'@spinajs/authn-token': major
'@spinajs/authn-totp': major
'@spinajs/authn-webauthn': major
'@spinajs/authz': major
'@spinajs/authz-abac': major
'@spinajs/authz-fs': major
'@spinajs/authz-http': major
'@spinajs/authz-orm': major
'@spinajs/authz-queue': major
'@spinajs/authz-rbac': major
'@spinajs/authz-rebac': major
'@spinajs/authz-workflow': major
'@spinajs/session-provider-db': major
'@spinajs/session-provider-dynamodb': major
---

The shipped config files of these packages no longer repeat the defaults of their schemas. An app that imports the packages it uses gets the same configuration as before.

Migration: import a package before you read its keys; a package that is installed but not imported has no defaults any more. Do not import `lib/config/*.js` of a package for its defaults, read the loaded configuration. A package of your own that adds entries to `authz.abac.stores` or `authz.fsAcl.relations` in its config file now replaces the default list: repeat the default entries there.
