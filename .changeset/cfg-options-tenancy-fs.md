---
"@spinajs/tenancy": patch
---

`fsTenant` declares its options as a JSON schema: `provider` is required, `prefix` must be a string and `dedicated` a map of tenant ids to provider names, and a bad `fs.providers` entry fails the boot with `InvalidConfiguration`. The boot checks between providers also see a class registered over the one an entry names.
