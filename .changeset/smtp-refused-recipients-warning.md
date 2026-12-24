---
"@spinajs/email-smtp-transport": patch
---

When the SMTP server accepts a mail but refuses some of its recipients, the transport logs a warning with the connection, the message id and the counts; the refused addresses are in the trace line. `send()` still resolves.
