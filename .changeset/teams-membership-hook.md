---
"@spinajs/teams": minor
---

`@spinajs/teams`: the port `TeamMembershipHook` is asked when someone is given a role at a team or a group (`addTeamMember`, `addGroupMember`, `setTeamRole`, `grant`, `transferOwnership`, the owner of `createTeam`) or accepts an invitation; it may refuse, and the commands it returns run with the join in one batch as `SYSTEM`, after the actor's command passed a dry run (for the owner of `createTeam`, after `team:create` at the parent, in the creation batch). The default adds nothing.
