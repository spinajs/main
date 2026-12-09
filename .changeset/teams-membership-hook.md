---
"@spinajs/teams": minor
---

`@spinajs/teams`: the port `TeamMembershipHook` is asked when someone joins a team or a group, directly or by an accepted invitation; it may refuse, and the commands it returns run with the join in one batch as `SYSTEM`, after the actor's command passed a dry run. The default adds nothing.
