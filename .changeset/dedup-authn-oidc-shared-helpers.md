---
"@spinajs/authn-oidc": patch
---

Uses `sha256`, `encodeB64url`, `timingSafeEqualStr`, `formUrlEncode`, `readCappedText` and `isDevOrTestEnv` from the shared packages instead of local copies; state, nonce, PKCE values and the flow cookie stay byte-identical. A failing stream cancel on an oversized provider answer no longer replaces the "too large" error.
