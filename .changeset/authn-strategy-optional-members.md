---
"@spinajs/authn": major
---

`accepts` and `linkingFor` are optional methods of `AuthenticationStrategy`. Until now the login looked for them by name on the strategy object, so a method with a wrong signature compiled and the feature was off. What they do does not change: `accepts` takes only `true`, and a strategy without `linkingFor`, or one that throws, links nothing by itself.

Removed: the interfaces `CredentialSelector` and `ExternalLinkingStrategy` and the function `isCredentialSelector`. Delete `implements CredentialSelector` or `implements ExternalLinkingStrategy` from your strategy and keep the method. `ExternalLinkingSwitches` stays and is also in `@spinajs/authn/contracts`.
