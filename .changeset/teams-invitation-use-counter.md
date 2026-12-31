---
"@spinajs/teams": patch
---

The use counter of an invitation stays right when several people accept at the same moment. `accept` raises `uses` with one conditional update instead of reading it and writing it back, so it no longer gives up with `InvalidOperation` ("accepted by many users at once") while uses are left. Two accepts of the same user sent together (a double click) both get the result and count once; the second one failed before. When the grant fails after the use was counted, only that use is given back; before, an accept of another person in between could be lost from the counter, and the invitation then let in more people than `maxUses`.
