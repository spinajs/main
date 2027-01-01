---
"@spinajs/teams-http": major
---

Breaking: the five team lists (`GET /teams`, `/teams/:team/groups`, `/teams/:team/invitations`, `/teams/:team/members`, `/groups/:group/members`) answer a plain array of rows. The total travels in `X-Total-Count`, the range in `Content-Range` and the other pages in `Link`. `membersJson`, `TeamsTeamPage`, `TeamsGroupPage`, `TeamsMemberPage` and `TeamsInvitationPage` are removed (for `membersJson(page)` use `page.items.map(memberJson)`); `TEAMS_PAGE_LINKS` is new, the `links` of a `PagedOk` paged by `page` and `size`.

Migration:

- before: `const { items, total } = await res.json();`
- after: `const items = await res.json(); const total = Number(res.headers.get('X-Total-Count'));`
