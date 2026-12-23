---
"@spinajs/authn-totp": patch
---

`authn.mfa.totp` is checked by the configuration schema only: `TotpMfaStep` no longer re-checks `digits`, `period`, `window` and `recoveryCodes` on first use, so constructor `options` must stay within the schema ranges.
