---
"@spinajs/authn-session": patch
---

`DefaultSessionIssuer` reads `authn.session.touchThresholdSeconds` as the schema validated and defaulted it, without its own fallback to 60 seconds.
