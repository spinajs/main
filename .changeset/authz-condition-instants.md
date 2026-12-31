---
"@spinajs/authz": patch
---

A condition that compares `env.now` with an ISO 8601 date compares instants, so a date with an offset or without milliseconds is exact. Before, the two were compared as text. A date alone is midnight UTC. Other text and `resource.*` fields are compared as before.
