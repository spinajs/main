---
"@spinajs/privacy": patch
---

`privacy:erase` no longer names `privacy:forget-audit` when an erasure that wrote no step failed on a listener: the replay refuses such a report. The message now ends with "rerun privacy:erase, the report cannot be replayed" instead.
