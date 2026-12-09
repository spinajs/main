---
"@spinajs/teams": patch
---

`@spinajs/teams`: `createGroup` and `createTeam` insert the new row before they link its member set to the team (or the parent team), so `authz.rbac.setsWithin` can place the set by the row's ancestors. A refused link deletes the row again; a crash between the two leaves an unlinked group that grants nothing (the docs give the repair); a failed undo is reported with the link's error.
