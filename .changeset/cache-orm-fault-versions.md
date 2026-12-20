---
"@spinajs/cache-orm": patch
---

The fault suite also checks a replica restarted during an outage, also when its copy of an old entry would start a lifetime of its own, and seeded runs that lose tag versions, restart replicas and keep checking after a fault expired; each against a deliberately broken implementation too. `docs/cache-orm/04-guarantees.md` names what the suites must see fail and what they do not prove. No runtime change.
