---
'@spinajs/authn': patch
'@spinajs/authn-http': minor
---

The schema of `authn.webhooks` moves from `AUTHN_CONFIGURATION_SCHEMA` of `@spinajs/authn` to the new `AUTHN_WEBHOOKS_CONFIGURATION_SCHEMA` of `@spinajs/authn-http`, the package that reads the key. Keys, defaults and checks stay as they are.
