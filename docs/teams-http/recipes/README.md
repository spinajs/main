# teams-http recipes

Task-first guides to the REST routes of `@spinajs/teams-http`: a team admin screen in your client, the invitation link flow from mail to membership, and your own routes guarded by team roles. For the services behind the routes, see the [teams recipes](../../teams/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Build a team admin screen on the routes](01-build-a-team-admin-screen.md) | Your client lists teams and members, shows controls by the caller's permissions and turns refusals into messages |
| [Accept an invitation from an email link](02-accept-an-invitation-from-an-email-link.md) | Admins invite by email or link, and the invitee signs in or signs up before joining |
| [Add your own routes under a team](03-add-your-own-routes-under-a-team.md) | Your app serves team-owned records at `/teams/:team/...`, guarded by team roles, with the same errors and paging as the team routes |
