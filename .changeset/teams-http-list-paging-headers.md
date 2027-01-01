---
"@spinajs/teams-http": major
---

Breaking: the five team lists (`GET /teams`, `/teams/:team/groups`, `/teams/:team/invitations`, `/teams/:team/members`, `/groups/:group/members`) answer a plain array of rows. The total travels in `X-Total-Count`, the range in `Content-Range` and the other pages in `Link`. `membersJson`, `TeamsTeamPage`, `TeamsGroupPage`, `TeamsMemberPage` and `TeamsInvitationPage` are removed (for `membersJson(page)` use `page.items.map(memberJson)`); `pageQuery()` and `sizeQuery()` are removed (write the schema in the decorator, such as `@Query({ type: 'integer', minimum: 0 }) page`, where the compiler can read that pages count from 0); `TEAMS_PAGE_LINKS` is new, the `links` of a `PagedOk` paged by `page` and `size`.

Migration:

- before: `const { items, total } = await res.json();`
- after: `const items = await res.json(); const total = Number(res.headers.get('X-Total-Count'));`
