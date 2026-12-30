---
"@spinajs/configuration-db-source": patch
---

A watched row of the `configuration` table can hold a reference such as `aws-secrets://prod/mail`. The watch poll leaves the row alone when the protocol of the reference is registered, so the value loaded at the start stays. A `json` row with a reference inside is left alone as a whole: a change to another field of it applies at the next start. The same holds for an option that code declares after the start. A row that changes to a reference while the application runs keeps its old value until the next start or `Configuration.load()`; the poll logs one line that says so.

A watched `json` row replaces the whole object on a poll. Leave `Watch` off for it when another row or a config file sets a key below it.
