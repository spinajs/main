---
"@spinajs/authz-replay": patch
---

`TupleRowContributor` reads a ReBAC change whose row image is present but does not decode as unreadable (a gap), never as an absent image: such an image may hide a tuple moved in place.
