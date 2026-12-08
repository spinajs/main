---
"@spinajs/email-smtp-transport": patch
---

The package compiles again on v4. A password, refresh token or client secret shorter than 4 characters is again left out of the redaction of SMTP errors, so it does not blank ordinary words of a reply.
