---
"@spinajs/authz-convert": patch
---

`spinajs-authz-convert` no longer copies a key of `rbac.otpauth` that `authn.mfa.totp` does not have, so the converted configuration starts. Such a key is listed in `authz-warnings.md` under "Convert by hand" (exit code `2`). The 2.x key `secretSize` is listed as removed: TOTP secrets always have 20 bytes now. An `rbac.otpauth` that is not an object is refused.
