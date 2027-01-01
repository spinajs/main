---
"@spinajs/authn-webauthn": major
---

`WebAuthnPasskeyService`, `WebAuthnMfaStep` and `PasskeyStrategy` are built by DI only and run their ceremonies through one service, `WebAuthnCeremonyService`. Their answers do not change.

Removed: the constructor arguments of the three classes with `WebAuthnPasskeyServiceDeps`, `WebAuthnMfaStepDeps` and `PasskeyStrategyDeps`, and the functions `newChallenge` and `takeChallenge`. Code that built one of the classes with `new` registers its stores (`container.register(MemoryWebAuthnCredentialStore).as(WebAuthnCredentialStore)`), sets `authn.webauthn` in the configuration and resolves the class.
