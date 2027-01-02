---
"@spinajs/authn-testing": major
---

The behaviour rules A35 (registration) and A36 (email codes) are removed, with the port `registrar`, the class `FakeIdentityRegistrar`, the purpose `account-exists` of `OutboxPort.sent` and the override `authn.local.emailCode` of `ConfigOverrides`. Only `@spinajs/authn-local` mails codes and the account-exists notice, and its own tests check both.
