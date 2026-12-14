# authn-webauthn recipes

Task-first guides to `@spinajs/authn-webauthn`: registering passkeys, passwordless sign-in, a security key as the second factor, and passkey management with your own rules.

| Recipe | Use it when |
| --- | --- |
| [Let a signed-in user register a passkey](01-register-a-passkey.md) | You turn passkeys on, for one host or several hosts of one domain |
| [Sign users in with a passkey](02-sign-in-with-a-passkey.md) | Users should sign in without a password, or a test must prove the passkey login works |
| [Ask for a security key after the password](03-security-key-as-second-factor.md) | A password login must pass a WebAuthn second factor, with recovery codes |
| [Let users manage their passkeys, under your rules](04-manage-passkeys.md) | Users list and remove passkeys, and the app adds rules or a support tool removes a lost one |
