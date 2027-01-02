---
"@spinajs/authn-keys": major
---

`KeyChallengeService` issues and redeems the register and login challenges, for `DefaultKeyRegistry` and `KeyChallengeStrategy` alike. Both have it injected as `Challenges` in place of a `SecretStore`. The functions it replaces are gone: `challengeSecretPurpose`, `newChallengeRid`, `challengeId`, `parseChallengeId`, `isChallengeNonce`, `verifyChallengeSignature` and `loginChallengeIdentity`. `challengeSigningInput` and `signChallenge` stay for clients.

To read the challenge audience from somewhere else, override `audience` of `KeyChallengeService`; `KeyChallengeStrategy` has no `audience` any more. The signed bytes, the challenge ids and the stored rows are as before.
