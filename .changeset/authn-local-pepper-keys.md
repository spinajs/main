---
"@spinajs/authn-local": major
---

An unknown key in `authn.local.pepper`, or in an entry of its `previous` list, now stops the start with an error that names the key and never its value. A misspelt `secret` was ignored before, so passwords were hashed without a pepper and nobody was told.

Migration: correct the key.

- `secret` was misspelt: hashes made in the meantime have no pepper. They still verify, and each is replaced by a peppered one at the next login of its user.
- `version` was misspelt: hashes made in the meantime carry version `1`. If you set another version now, keep the same secret under version `1` in `previous`, or these users cannot log in: `{ secret, version: 2, previous: [{ secret, version: 1 }] }`. They are moved to the new version at the next login.
- `previous` was misspelt: users whose hash was made under an older pepper could not log in. They can again.
