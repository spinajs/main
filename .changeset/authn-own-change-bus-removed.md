---
"@spinajs/authn": major
---

`CredentialChangeBus`, `CredentialChange`, `InProcessCredentialChangeBus`, `credentialChangeTags` and the entry `@spinajs/authn/bus` are gone. Inject `MessageBus` of `@spinajs/message-bus` and publish or hear the tags of `@spinajs/authn/contracts` (`credentialTag`, `identityTag`, `ALL_CREDENTIALS_TAG`), for example `publish([identityTag(identity)])` instead of `publish({ kind: 'identity', identity })`.
