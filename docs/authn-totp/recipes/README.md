# authn-totp recipes

Task-first guides to what `@spinajs/authn-totp` adds on top of the TOTP login: key rotation for the stored secrets, recovery from a lost authenticator, and deterministic tests of codes, drift and replay. To turn TOTP on and enrol users over HTTP, start with [Turning TOTP on](../01-setup.md).

| Recipe | Use it when |
| --- | --- |
| [Rotate the TOTP encryption key](01-rotate-the-encryption-key.md) | The key that encrypts TOTP secrets must change; old keys stay readable until every enrolment has moved |
| [Get a user back in after a lost authenticator](02-recover-a-lost-authenticator.md) | A user lost the phone: sign in with a recovery code, enrol a new phone, or reset through support |
| [Test TOTP codes, clock drift and replay with a fixed clock](03-test-totp-with-a-fixed-clock.md) | Tests must know exactly which codes pass, or a QA account needs a secret you choose |
