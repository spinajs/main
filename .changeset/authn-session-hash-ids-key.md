---
"@spinajs/authn-session": major
---

The configuration key `authn.session.hashIds` is gone. It accepted only `true` and nothing read it: session ids are always stored hashed. Delete it from your configuration. `UserSession` is no longer a class for the container; build it with `new UserSession(partial)`, as before.
