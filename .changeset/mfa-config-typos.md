---
"@spinajs/authn-totp": major
"@spinajs/authn-webauthn": major
---

An unknown key under `authn.mfa.totp` or `authn.webauthn.challenges` stops the start with an error that names the key. Before, such a key had no effect and the default stayed.

Breaking: an app with a mistyped or old key in one of the two blocks does not start until the key is corrected or removed. The keys are `issuer`, `algorithm`, `digits`, `period`, `window` and `recoveryCodes` under `authn.mfa.totp`, and `maxRows` under `authn.webauthn.challenges`. Check a configuration that an earlier `spinajs-authz-convert` wrote: it copied `rbac.otpauth` with every key it found.
