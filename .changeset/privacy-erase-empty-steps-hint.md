---
"@spinajs/privacy": patch
---

`privacy:erase` no longer names `privacy:forget-audit` when an erasure that wrote no step failed on a listener: the replay refuses such a report, so the message now asks for a committed step as the replay does.
