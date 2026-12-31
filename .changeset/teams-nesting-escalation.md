---
"@spinajs/teams": patch
---

Nesting a group or a team no longer hands out a role its actor could not grant. `GroupService.createGroup`, `moveGroup` and `addGroupMember` (with a group or a team), and `TeamService.createTeam` (with a `parentId`) and `moveTeam`, are refused with `AuthzAdminFailure` when the parent's member set, or a set above it, holds a role the nested members would gain and the actor may not add a member to the parent: `escalation` when it does not cover the role, `forbidden` without `team:members.manage` or `group:members.manage` there. Before, a `team.admin` could move its own group below one holding a `$global` role and get that role.

The whole role of the parent counts, also a grant with a condition that is not met (for example `requiresTag`): when the owner of the team does not hold that permission itself, creating, moving or adding a group or team below such a parent is refused with `escalation` to the owner too, as adding a person there already is. Build the structure before granting the role, or let somebody who holds the permission do it.

Unchanged: parents that hold no role beyond the team structure, moves that give the members nothing new, and `SYSTEM`.
