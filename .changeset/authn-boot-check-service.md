---
"@spinajs/authn": major
"@spinajs/authn-http": patch
"@spinajs/configuration": minor
---

`AuthnBootCheck` of `@spinajs/authn/boot` is the one service that checks the authn configuration: `DefaultAuthnService` calls its `enforce()` at boot, `authn:check-config` its `findings()`. What is refused, where, and the messages are the same.

These exports of `@spinajs/authn/boot` are gone: `checkAuthnConfig`, `checkAuthnSecrets`, `authnSecretFindings`, `secretStoringSteps` and the type `SecretStoringSteps`. Instead of `checkAuthnConfig(container)` write `(await container.resolve(AuthnBootCheck)).findings()`.

`FrameworkConfiguration.schemasOfLineage()` of `@spinajs/configuration` is public: the schemas registered now in its container and the ancestors.
