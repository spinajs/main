# Build a team admin screen on the routes

Give your users a "Team settings" page: their teams, each team's members with roles, and buttons to add, promote, remove and hand over. Every action is one call to a `@spinajs/teams-http` route; the server checks each call, so the client only decides which buttons to show.

## When to use

- A browser or mobile client manages teams and you do not want to write team controllers.
- Different people see different controls: members read, admins manage people, owners also transfer and delete.
- You need one error shape to turn into messages, whatever route refused.

## What you need

- Packages: `@spinajs/teams-http` on a working `@spinajs/teams` setup: the teams migrations, `DbAssignmentStore`, `DbAuthzAdminBackend` and a role with `team:create` at `$global` ([Create a team and manage its members](../../teams/recipes/01-create-a-team-and-manage-members.md)).
- `@spinajs/authz-http` for `POST /user/access/checks`, which tells the client what the caller may do ([Client access API](../../authz-http/07-client-access-api.md)).
- A signed-in user: every route answers 401 without a session or token.

## Steps

1. Write one fetch helper that turns every refusal into a code. Teams answers `{ error: { code, message, field? } }`; a refusal of the route's own `@Access` check answers authz-http's `{ error: 'forbidden', permission, resource, reason }`.

```ts sample
export class TeamsApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly field?: string,
  ) {
    super(message);
  }
}

function toError(status: number, body: unknown): TeamsApiError {
  const error = (body as { error?: unknown } | null)?.error;
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code, message, field } = error as { code: string; message: string; field?: string };
    return new TeamsApiError(status, code, message, field);
  }
  if (typeof error === 'string') return new TeamsApiError(status, error, 'Not allowed');
  return new TeamsApiError(status, `http_${status}`, 'Request failed');
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

async function request<T>(method: Method, path: string, body?: unknown): Promise<{ json: T; headers: Headers }> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) throw toError(res.status, json);
  return { json: json as T, headers: res.headers };
}

export async function api<T>(method: Method, path: string, body?: unknown): Promise<T> {
  return (await request<T>(method, path, body)).json;
}

/** One page of a list route: the body is the array of rows, the total a header. */
export async function apiPage<T>(path: string): Promise<{ rows: T[]; total: number }> {
  const { json, headers } = await request<T[]>('GET', path);
  return { rows: json, total: Number(headers.get('X-Total-Count')) };
}
```

2. Load the screen. `GET /user/teams` lists the caller's teams with the caller's roles there; it is the "my teams" list for everyone, while `GET /teams` refuses a caller who can read no team. `GET /teams/:team/members` pages through the members: the rows are the body, the total is in `X-Total-Count`. One `POST /user/access/checks` answers which controls to show.

```ts sample
declare function api<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T>;
declare function apiPage<T>(path: string): Promise<{ rows: T[]; total: number }>;

interface Team {
  id: string;
  parentId: string | null;
  slug: string;
  name: string;
  archivedAt: string | null;
}

interface MyTeams {
  teams: (Team & { roles: string[] })[];
  groups: { id: string; teamId: string; name: string; roles: string[] }[];
}

interface Member {
  subject: string;
  role: string;
  assignmentId: string;
  expiresAt: string | null;
}

const CONTROLS = ['team:members.manage', 'team:roles.manage', 'team:invitations.manage', 'team:ownership.transfer', 'team:delete'] as const;
type Control = (typeof CONTROLS)[number];

export interface TeamScreen {
  team: Team;
  members: Member[];
  total: number;
  can: Record<Control, boolean>;
}

export async function myTeams(): Promise<MyTeams> {
  return await api<MyTeams>('GET', '/user/teams');
}

export async function loadTeamScreen(teamId: string, page = 0): Promise<TeamScreen> {
  const id = encodeURIComponent(teamId);
  const [team, members, access] = await Promise.all([
    api<Team>('GET', `/teams/${id}`),
    apiPage<Member>(`/teams/${id}/members?page=${page}&size=50`),
    api<{ results: boolean[] }>('POST', '/user/access/checks', {
      checks: CONTROLS.map((permission) => ({ object: { type: 'team', id: teamId }, permission })),
    }),
  ]);
  const can = Object.fromEntries(CONTROLS.map((p, i) => [p, access.results[i]])) as Record<Control, boolean>;
  return { team, members: members.rows, total: members.total, can };
}
```

3. Wire the buttons. Subjects are `user:<id>` (or `group:<id>`, `team:<id>`) in bodies and URL-encoded in paths. Membership writes answer `{ ok: true }`.

```ts sample
declare function api<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T>;

const team = (id: string) => `/teams/${encodeURIComponent(id)}`;
const member = (id: string, subject: string) => `${team(id)}/members/${encodeURIComponent(subject)}`;

export async function addMember(teamId: string, userId: string, role = 'team.member'): Promise<void> {
  await api('POST', `${team(teamId)}/members`, { subject: `user:${userId}`, role });
}

/** Replaces every role the subject holds at the team with this one. */
export async function changeRole(teamId: string, subject: string, role: string): Promise<void> {
  await api('PATCH', member(teamId, subject), { role });
}

export async function removeMember(teamId: string, subject: string): Promise<void> {
  await api('DELETE', member(teamId, subject));
}

/** The caller stays on as team.admin unless keepAs says otherwise; null leaves nothing. */
export async function handOver(teamId: string, newOwnerId: string, keepAs: string | null = 'team.admin'): Promise<void> {
  await api('POST', `${team(teamId)}/transfer`, { to: `user:${newOwnerId}`, keepAs });
}
```

4. Turn codes into messages. The codes are a stable contract; the messages are not.

```ts sample
declare class TeamsApiError extends Error {
  readonly status: number;
  readonly code: string;
}

const MESSAGES: Record<string, string> = {
  forbidden: 'You are not allowed to do this.',
  escalation: 'You cannot give or change a role above your own.',
  last_holder: 'The team needs an owner. Hand the team over first.',
  self_lockout: 'You cannot remove the access you need to manage this team.',
  protected_role: 'This role can only be changed by the system.',
  unknown_role: 'This role does not exist.',
  not_found: 'This team or member no longer exists.',
  conflict: 'This person already has that role.',
};

export function messageFor(e: unknown): string {
  if (!(e instanceof TeamsApiError)) return 'Something went wrong. Try again.';
  if (e.status === 401) return 'Your session has ended. Sign in again.';
  return MESSAGES[e.code] ?? 'The request was refused.';
}
```

## How it works

```mermaid
sequenceDiagram
  participant UI as Admin screen
  participant R as teams-http route
  participant S as TeamService
  participant A as AuthzAdmin
  UI->>R: PATCH /teams/t1/members/user%3Abob
  R->>R: @Access team:roles.manage at team t1
  R->>S: setTeamRole(caller, t1, user:bob, role)
  S->>A: revoke and grant as the caller
  A-->>S: refused (escalation, last_holder) or done
  S-->>R: result or AuthzAdminFailure
  R-->>UI: ok true or error code with 403
```

- Each route checks its permission at the team in the path, then the service checks again and writes through `AuthzAdmin` as the caller. The admin guard refuses a role above the caller's own (`escalation`) and removing the last `team.owner` (`last_holder`).
- `teams-http` maps service errors to statuses in `teamsFailureAnswer()`: refusals 403, missing rows 404, refused states 409, a crashed action hook 500, the rest 400. A body that breaks its schema gets http's validation 400 before any of this.
- The members list has one entry per subject and role. A top-level group of the team appears too, as `group:<id>` with `team.member`, and so does a sub-team, as `team:<id>`: their members are team members through that link ([Build teams from groups and sub-teams](../../teams/recipes/02-groups-and-sub-teams.md)).
- The access checks are a hint for the UI. The route decides; a hidden button only saves the user a 403.

## Variations

- **Refresh when an admin changes my roles.** Listen to `GET /user/access/events` and run the access checks again on `authz.changed` ([Access events](../../authz-http/08-access-events.md)).
- **Groups.** `GET /teams/:team/groups` lists the groups the caller may read, `POST /teams/:team/groups` creates one, and `/groups/:group/members` adds and removes people; the same error shape applies.
- **Retire a team.** `POST /teams/:team/archive` freezes writes under the team, `DELETE /teams/:team` soft-deletes it, `POST /teams/:team/restore` brings it back within the grace period. Purging has no route; see [Archive, delete and purge teams](../../teams/recipes/05-archive-delete-purge.md).

## Pitfalls

- **Encode the subject in the path.** `user:42` goes into the URL as `user%3A42`; a raw `/` or `?` in an id would change the route.
- **`PATCH` of a member replaces roles.** A member with `team.admin` and an extra app role keeps only the one you send.
- **Structural entries have no "Remove" button.** Removing a top-level group or a sub-team from the member list answers 400 `invalid_request`: move or delete the group or sub-team instead.
- **`X-Total-Count` is what the caller may see**, not the whole table. Page with `page` (from 0) and `size` (1 to 200, default 50). The `Link` header names the other pages too, as paths without a host: resolve one with `new URL(link, res.url)`.
- **No route sets a role on one group.** `group.manager` at a group is granted through `@spinajs/authz-http-admin` or `TeamService.grant` in your own code.

## See also

- [`@spinajs/teams-http`](../README.md)
- [Client access API](../../authz-http/07-client-access-api.md)
- [Create a team and manage its members](../../teams/recipes/01-create-a-team-and-manage-members.md)
- [Accept an invitation from an email link](02-accept-an-invitation-from-an-email-link.md)
