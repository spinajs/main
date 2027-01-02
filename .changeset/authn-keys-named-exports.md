---
"@spinajs/authn-keys": major
---

The package exports its services, contracts, model and migration by name. Helpers that only the package uses are no longer public:

- `isCanonicalPoint`, `isSmallOrder`, `SMALL_ORDER`: `checkPublicJwk` makes these checks.
- `digestMatches`, `parseByteSequenceDictionary`, `lowerCaseHeaders`, `ParamValue`: `HttpSignatureStrategy` uses them on the request.
- `parseStrictJson`: `StrictJwsVerifier` uses it on the token.
- `SIGNATURE_BYTES`: both algorithms sign 64 bytes.

New is the type `CheckedSignature`, what `HttpSignatureStrategy.check()` returns. A subclass that overrides `check()` can name it, and compiles with `declaration: true`.

What a client needs to sign stays: `LocalJwsSigner`, `signRaw`, `signChallenge`, `challengeSigningInput`, `signatureBase`, `parseSignatureInput`, `thumbprint` and `assertionIssuer`.
