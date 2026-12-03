---
"@spinajs/audit": patch
---

The `AuditFilter.subject` and `AuditTrail.of` doc comments state the rule the shipped readers already follow: a subject filter compares `type` and `id` exactly, trailing spaces and case included. `docs/audit/10-custom-stores-and-sinks.md` says the same for a custom `AuditReader`, and what `@spinajs/orm-history` does with a reader that does not. No behaviour change.
