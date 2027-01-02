---
"@spinajs/authn-testing": major
---

The behaviour rules A35 (registration) and A36 (email codes) are removed, with the port `registrar`, the class `FakeIdentityRegistrar`, the purpose `account-exists` of `OutboxPort.sent` and the override `authn.local.emailCode` of `ConfigOverrides`. In SpinaJS only `@spinajs/authn-local` mails codes and the account-exists notice, and its own tests check both. A registrar of your own (`IdentityRegistrar`) is no longer checked by the kit: test that a taken login or address answers `exists` and changes nothing.
