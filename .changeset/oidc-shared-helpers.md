---
"@spinajs/authn-oidc": major
---

Removed: `MAX_SUBJECT_LENGTH` and `MAX_EMAIL_LENGTH`. Both were 255, the `maxLength` of `oidcSubjectField` in `@spinajs/authn/schemas`.

The package depends on `@spinajs/log-common` in place of `@spinajs/log`, which `@spinajs/http` still installs.
