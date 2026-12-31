---
"@spinajs/authz": patch
---

A condition that compares `env.now` with an ISO 8601 date compares instants, so a date with an offset or without milliseconds is exact. Before, the two were compared as text. A date alone is midnight UTC. Other text is compared as before.
