---
"@spinajs/teams": patch
"@spinajs/teams-http": patch
---

`GroupService.moveGroup` below another group now needs `group:members.manage` at that group too, as `addGroupMember(outer, { group })` does. Before, `group:update` at the moved group was enough, so a `group.manager` could move its own group below any group of the team and its members joined that group: they got its place in every access list that names the group.

What stops working: a `group.manager` moving its group below a group it does not manage gets `AccessDenied` (403 from `POST /groups/:group/move`). Grant it `group.manager` at the new parent, or let a `team.admin` move the group. `team.admin`, `team.owner` and `SYSTEM` are not affected, and a move to the top level of the same team needs no new right.
