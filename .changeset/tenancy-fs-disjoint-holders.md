---
'@spinajs/tenancy': patch
---

`@spinajs/tenancy/fs`: the providers that hold tenants' files must not meet, read through their `provider` chains in `fs.providers`. A dedicated provider whose chain holds a tenant provider, meets the backend chain of a tenant provider or meets the dedicated provider of another tenant, and two tenant providers whose backend chains meet (one backend serves one tenant provider), fail the boot with `InvalidOption`. A subclass of `fsTenant` registered under a service name of its own is held to the same checks.
