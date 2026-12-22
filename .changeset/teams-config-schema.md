---
"@spinajs/teams": patch
---

`teams.*` defaults come from the configuration schema only, which now also caps `teams.invitations.defaultTtlHours` at 8760 and is registered by a Bootstrapper too; the shipped config file carries the defaults, and `InvitationMailOptions.subject` is required.
