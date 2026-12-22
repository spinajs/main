---
"@spinajs/email": patch
"@spinajs/email-smtp-transport": patch
---

`EmailSenderSmtp` reads `resilience.retries`, `delay` and `timeout` as the `email` schema fills them (2, 500, 30000) instead of its own fallbacks; `EmailConnectionOptions.resilience` and its three fields are now required, so code that builds a sender by hand passes all three.
