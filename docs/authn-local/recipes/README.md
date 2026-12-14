# authn-local recipes

Task-first guides to `@spinajs/authn-local`: password rules and blocklists, importing hashes from another system, the pepper, scheduled password expiry, and login with a mailed code. Login, MFA policy and throttling of the core are in the [authn recipes](../../authn/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Set the rules every new password must pass](01-set-password-rules.md) | New passwords need a length, a pattern, or a check against company words and breaches |
| [Move users from another system without a password reset](02-migrate-users-with-their-hashes.md) | You import bcrypt or PBKDF2 hashes and want them replaced by argon2 on login |
| [Add a pepper to password hashes and rotate it](03-add-and-rotate-a-pepper.md) | A leaked database alone must not be enough to guess passwords |
| [Expire old passwords on a schedule](04-expire-old-passwords.md) | Passwords must be rotated after a number of days, with a warning first |
| [Let users sign in with a mailed code](05-sign-in-with-a-mailed-code.md) | A code by mail should log users in or serve as their second factor |
