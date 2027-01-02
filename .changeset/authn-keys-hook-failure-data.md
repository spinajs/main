---
"@spinajs/authn-keys": minor
---

The `key.register` and `key.revoke` events of an action that a failed hook stopped now name the hook class and why it failed (`error`, `timeout` or `depth`) in `data: { hook, failure }`, as the events of the other authentication actions do.
