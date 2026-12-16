---
"@spinajs/authz-ir": minor
"@spinajs/authz-replay": minor
---

Decision replay rebuilds a file ACL row that was moved or renamed after the decision where it was at the decision's instant, so such file decisions replay `faithful` instead of `unreplayable`. `HistoryContributor.subjectAt` takes an optional third argument, the read an image was found for, so a contributor whose rows move under their key can answer that an image did not hold on that read; `HistoricalTupleSource` reads a key that left a read since the decision where its last logged change put it, through the contributor's `current`. Contributors whose keys never change object, or whose `edges` refuse a move, keep working unchanged with two parameters; every contributor in this repository is one of them.
