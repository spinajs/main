---
'@spinajs/authn': major
'@spinajs/authn-http': patch
'@spinajs/authn-keys': patch
'@spinajs/authn-local': patch
'@spinajs/authn-oidc': patch
'@spinajs/authn-token': patch
'@spinajs/authn-totp': patch
---

`@spinajs/authn/contracts` holds contracts only. Three names leave it and the root of `@spinajs/authn`: import `AUTHN_FAILURE_BODY` from `@spinajs/authn-http`, and `CLI_ACTOR` and `cliContext` from `@spinajs/authn/boot`. The values are the same.
