---
"@spinajs/authn-oidc": patch
---

A provider's `access` block asks at login for API scopes and the preset's offline access (`OidcPreset.offline`); the token exchange reads `refresh_token`, `expires_in` and `scope`, and `OidcProvider.complete` captures the token set as a redacted `CapturedTokenSet` in `OidcTokenCapture.tokens`.
