---
"@spinajs/tenancy": patch
---

`fsTenant` declares its options as a JSON schema: `provider` is required, `prefix` and `dedicated` are checked, and a bad `fs.providers` entry fails the boot with `InvalidConfiguration`. The boot checks between providers read each entry with the defaults and coercion of its class.
