---
"@spinajs/email": patch
---

The `email` schema now holds the defaults (`templateFs`, `retry.count`, `attachments.check`, the password mail subjects and templates, `connections`, per-connection `resilience`) and refuses a negative or fractional `retry.count`, a `port` outside 1 to 65535 and a negative or fractional `resilience` value at boot; `templateFs: ''` sets no default template filesystem.
