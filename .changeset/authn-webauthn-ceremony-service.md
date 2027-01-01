---
"@spinajs/authn-webauthn": major
---

`WebAuthnPasskeyService`, `WebAuthnMfaStep` and `PasskeyStrategy` are built by DI only and run their ceremonies through one service, `WebAuthnCeremonyService`. Their answers do not change while the stores are registered. While one is missing, a malformed request gets its normal refusal instead of the configuration error, and a call that needs only the other store works.

Removed: the constructor arguments of the three classes with `WebAuthnPasskeyServiceDeps`, `WebAuthnMfaStepDeps` and `PasskeyStrategyDeps`, and the functions `newChallenge` and `takeChallenge`. Code that built one of the classes with `new` registers its stores (`container.register(MemoryWebAuthnCredentialStore).as(WebAuthnCredentialStore)`), sets `authn.webauthn` in the configuration and resolves the class.
