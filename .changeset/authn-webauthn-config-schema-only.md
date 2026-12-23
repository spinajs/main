---
"@spinajs/authn-webauthn": patch
---

`authn.webauthn` is checked by the configuration schema only: `challengeTtlSeconds` takes 1 to 3600 seconds (was 30 to 600 in the schema), and `assertWebAuthnOptions` is removed.
