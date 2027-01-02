# Manage project members from an admin screen

A members screen lists who holds which role on a project, offers only the roles the signed-in admin may grant, and grants, extends and revokes them. Every action is one call to the admin routes, and every refusal comes back as a code the screen can turn into a message.

## When to use

- A project, org or workspace settings page has a "Members" tab.
- The buttons must match what the admin may really do, without copying the guard rules into the frontend.
- A double click or a retried request must not grant twice.

## What you need

- Packages: `@spinajs/authz-http-admin` on the server; the client below needs only `fetch`.
- The setup of [Serve the admin API and decide who may use it](01-serve-the-admin-api.md): routes under `/internal/authz`, `project.admin` holding `authz:assignments.*` at the project.
- The screen is served from the app's own origin and calls the routes with the session cookie.

## Steps

1. List the members with keyset paging: follow the `Link` `rel="next"` of each page.
2. Find the roles the admin may grant: one dry run per role. `200` means allowed, `403` means refused; nothing is written.
3. Grant with a `reason` for the audit and an `idempotencyKey` made once per click.
4. Change the expiry with `PATCH`, revoke with `DELETE`, both by the assignment id from the list.
5. Turn the error code of a refusal into a message.

```ts sample
const ADMIN = '/internal/authz';

interface AdminError {
  code: string;
  message: string;
  field?: string;
}

type CommandResult = { ok: true; kind: string; id?: string; affected: number } | { ok: false; kind: string; error: AdminError };

export interface Member {
  id: string;
  subject: { type?: string; id?: string; set?: { role: string; scope: { type: string; id?: string } } };
  role: string;
  scope: { type: string; id?: string };
  tags?: string[];
  expiresAt?: string | null;
}

export class AdminRefused extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly field?: string,
  ) {
    super(`${status} ${code}${field ? ` (${field})` : ''}`);
  }
}

async function send(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<Response> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (res.status === 200) return res;

  const answer = (await res.json().catch(() => ({}))) as { results?: CommandResult[]; error?: AdminError };
  // A failed write names the failed command in results; a refused request has error.
  const failed = answer.results?.find((r) => !r.ok);
  const error = failed && !failed.ok ? failed.error : answer.error;
  throw new AdminRefused(res.status, error?.code ?? `http_${res.status}`, error?.field);
}

const call = async <T>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> => (await send(method, `${ADMIN}${path}`, body)).json() as Promise<T>;

const project = (id: string) => ({ type: 'project', id });
const user = (id: string) => ({ type: 'user', id });

export async function members(projectId: string): Promise<Member[]> {
  const rows: Member[] = [];
  let url: string | undefined = `${ADMIN}/assignments?${new URLSearchParams({ scope: `project:${projectId}`, limit: '200' })}`;
  while (url) {
    const res = await send('GET', url);
    rows.push(...((await res.json()) as Member[]));
    const next = /<([^>]+)>; rel="next"/.exec(res.headers.get('Link') ?? '')?.[1];
    url = next && new URL(next, res.url).href;
  }
  return rows;
}

export async function grantableRoles(userId: string, projectId: string, roles: readonly string[]): Promise<string[]> {
  const answers = await Promise.all(
    roles.map(async (role) => {
      try {
        await call('POST', '/assignments?dryRun=true', { subject: user(userId), role, scope: project(projectId) });
        return role;
      } catch (e) {
        if (e instanceof AdminRefused && e.status === 403) return undefined;
        throw e;
      }
    }),
  );
  return answers.filter((role): role is string => role !== undefined);
}

export async function grant(userId: string, role: string, projectId: string, actionId: string, expiresAt?: Date): Promise<string> {
  const query = new URLSearchParams({ reason: `granted ${role} on the members screen`, idempotencyKey: actionId });
  const { results } = await call<{ results: CommandResult[] }>('POST', `/assignments?${query}`, {
    subject: user(userId),
    role,
    scope: project(projectId),
    ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}),
  });
  const [granted] = results;
  if (!granted.ok || granted.id === undefined) throw new Error('grant answered without an assignment id');
  return granted.id;
}

export async function setExpiry(assignmentId: string, until: Date | null): Promise<void> {
  const query = new URLSearchParams({ reason: until ? 'access extended' : 'expiry removed' });
  await call('PATCH', `/assignments/${encodeURIComponent(assignmentId)}?${query}`, { expiresAt: until ? until.toISOString() : null });
}

export async function revoke(assignmentId: string, reason: string): Promise<void> {
  await call('DELETE', `/assignments/${encodeURIComponent(assignmentId)}?${new URLSearchParams({ reason })}`);
}

export function refusalText(e: AdminRefused): string {
  switch (e.code) {
    case 'forbidden':
      return 'You cannot manage the members of this project.';
    case 'escalation':
      return 'You cannot grant more access than you hold yourself.';
    case 'self_lockout':
      return 'You cannot remove your own admin access.';
    case 'last_holder':
      return 'Another admin must exist before this access is removed.';
    case 'protected_role':
      return 'This role is managed by the system.';
    case 'not_found':
      return 'This assignment no longer exists. Reload the list.';
    case 'conflict':
      return 'Someone changed this in the meantime. Reload and try again.';
    default:
      return `The change was refused (${e.code}).`;
  }
}
```

A click handler makes the action id once and keeps it across retries of the same click:

```ts
const actionId = crypto.randomUUID();
const id = await grant('42', 'editor', 'p1', actionId);
```

## How it works

- Each write route runs one `AuthzAdmin.execute` batch as the signed-in caller. The permission check and `DefaultAdminGuard` run on the server, so the dry run answers what the real grant would answer at that moment: `403 escalation` for a role above the admin's own access, `403 forbidden` outside the projects the admin manages.
- `dryRun=true` validates, checks and guards, applies, then rolls back. It ignores `idempotencyKey`.
- A request whose `idempotencyKey` the backend already holds for this caller (24 hours) answers the stored results and writes nothing.
- A grant identical to a live assignment answers `200` with the existing id and adds no row.
- The list hides expired assignments; `includeExpired=true` shows them. A page with more rows after it links to them in its `Link` header, and `X-Total-Count` holds the number of members.
- After a change commits, the clients it affects get an `authz.changed` event on [the access events stream](../../authz-http/08-access-events.md), so their UI can reload its permissions.

Every status and code: [Admin routes](../01-admin-routes.md#answers-and-status-codes). The route details: [Role assignments](../03-role-assignments.md).

## Variations

- **Grant a team, not each user.** Grant the role to a subject set: `{ set: { role: 'team.member', scope: { type: 'team', id: 't1' } } }` as `subject`. The role named in the set needs `subjectSet: true` ([Teams, groups and other subject sets](../../authz-rbac/04-assigning-roles.md#teams-groups-and-other-subject-sets)).
- **Promote on a ladder.** With roles on a ladder (`viewer`, `editor`), send `replaceLadder: true` in the grant body; the new rank replaces the old one in one command ([Ladders](../../authz-rbac/06-ladders-tags-and-implied-roles.md)).
- **Several changes, all or nothing.** A transfer of ownership, or adding a team member, goes through `POST /internal/authz/commands` with `assignment.revokeWhere`, `set.addMember` and the rest ([Command batches](../02-command-batches.md)).
- **Tags.** `PATCH` with `addTags` or `removeTags` changes the tags without touching the others; `tags` replaces them all.
- **Invite with a link.** `POST /internal/authz/links` creates a share link that grants a role; its token is in the answer once ([Share links](../04-share-links.md)).

## Pitfalls

- **Dry runs spend the write limit.** Each dry run is a `POST /internal/authz/assignments` and counts against the `writes` limit of the caller (120 per 60 s by default). Run `grantableRoles` when the grant dialog opens, not on every render.
- **One idempotency key per action.** Reusing a key for a different grant answers the first grant's results and writes nothing.
- **`tags` replaces the whole set.** Send only the keys that change in a `PATCH`.
- **Expiry dates need seconds.** `2027-01-01` is refused with `400 invalid_request` on `expiresAt`; `toISOString()` always fits.
- **A UI on another origin.** authn-http's CSRF origin guard refuses cross-origin writes made with the session cookie (`403 E_CSRF_ORIGIN`) unless the origin is allowed ([CSRF origin guard](../../authn-http/04-csrf-origin-guard.md)).

## See also

- [Role assignments](../03-role-assignments.md)
- [Admin routes](../01-admin-routes.md)
- [Admin guard](../../authz-rbac/09-admin-guard.md) in authz-rbac
- [Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md) in the authz recipes
