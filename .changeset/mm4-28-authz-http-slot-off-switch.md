---
"@spinajs/authz-http": minor
---

From the 3.x merge-up (#905): a slot endpoint whose `enabled` is false answers 404. `SlotSettings.endpoints` is optional; a subclass that returns it can turn single endpoints off, and such an endpoint needs no slot.
