---
"@spinajs/authn-oidc": major
---

`sha256hex` is no longer exported: import `sha256` from `@spinajs/util/crypto`. The package uses `sha256`, `encodeB64url`, `timingSafeEqualStr`, `formUrlEncode`, `readCappedText` and `isDevOrTestEnv` from the shared packages instead of local copies; state, nonce, PKCE values and the flow cookie stay byte-identical. A failing stream cancel on an oversized provider answer no longer replaces the "too large" error.
