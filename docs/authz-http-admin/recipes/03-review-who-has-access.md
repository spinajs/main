# Review who can access a resource

An access review asks three questions: who can do this on this resource, what does this person hold anywhere, and which share links are still open. The admin routes answer each one with a paged list, and the holders list adds a fresh decision per person, so the report shows what a check would answer, not only which rows exist.

## When to use

- A periodic access review (SOC 2, ISO 27001) needs a list of who can approve, delete or export.
- A user leaves or changes team, and you need everything they hold before revoking it.
- A "Who has access" panel next to a document or project.

## What you need

- Packages: `@spinajs/authz-http-admin`, `@spinajs/authz-rbac` on the server; the script below needs only `fetch`. It calls the routes under `/internal/authz`, as recipe 01 moves them; with the default base path they are under `/authz`.
- A reviewer principal with `authz:holders.read` and `authz:links.read` at the resource, and `authz:assignments.read` at `$global` for the per-user report ([Serve the admin API and decide who may use it](01-serve-the-admin-api.md)).
- The permissions you ask about declared with the resource types you query ([Declaring permissions](../../authz/02-permissions.md)).

## Steps

1. Ask `GET /authz/holders` for every subject that holds a permission on the resource, with `expandSets=true` to list team and group members one by one.
2. Ask `GET /authz/assignments` with `subject=user:<id>` and `includeExpired=true` for everything one user holds.
3. Ask `GET /authz/links` with `scope` for the share links on the resource.
4. Follow the `Link` `rel="next"` of each page until a page has none.

```ts sample
const ADMIN = 'https://app.example.com/internal/authz';

interface Ref {
  type: string;
  id?: string;
}

type Subject = { type: string; id: string } | { set: { role: string; scope: Ref } };

interface Holder {
  subject: Subject;
  via: { role: string; scope: Ref; assignment: string; set?: { role: string; scope: Ref } }[];
  decision?: { allowed: boolean; conditional: boolean; reason?: string };
}

interface Assignment {
  id: string;
  subject: Subject;
  role: string;
  scope: Ref;
  tags?: string[];
  expiresAt?: string | null;
}

interface Link {
  id: string;
  scope: Ref;
  expiresAt: string | null;
  createdBy?: { type: string; id: string };
}

const refText = (r: Ref): string => (r.id === undefined ? r.type : `${r.type}:${r.id}`);
const subjectText = (s: Subject): string => ('set' in s ? `set:${s.set.role}@${refText(s.set.scope)}` : `${s.type}:${s.id}`);

async function* rows<T>(bearer: string, path: string, query: Record<string, string>): AsyncGenerator<T> {
  let url: string | undefined = `${ADMIN}${path}?${new URLSearchParams(query)}`;
  while (url) {
    const res: Response = await fetch(url, { headers: { Authorization: `Bearer ${bearer}` } });
    if (res.status !== 200) {
      const { error } = (await res.json()) as { error?: { code: string; field?: string } };
      throw new Error(`${path}: ${res.status} ${error?.code}${error?.field ? ` on ${error.field}` : ''}`);
    }
    yield* (await res.json()) as T[];
    // The target is a path without a host, which Node's fetch refuses.
    const next = /<([^>]+)>; rel="next"/.exec(res.headers.get('Link') ?? '')?.[1];
    url = next && new URL(next, res.url).href;
  }
}

/** One line per holder: who, through which assignments, and what a fresh check answers for them. */
export async function holdersReport(bearer: string, resource: string, permission: string): Promise<string[]> {
  const lines: string[] = [];
  for await (const h of rows<Holder>(bearer, '/holders', { scope: resource, permission, expandSets: 'true', limit: '50' })) {
    const via = h.via.map((v) => `${v.role}@${refText(v.scope)}${v.set ? ` as member of ${v.set.role}@${refText(v.set.scope)}` : ''}`).join('; ');
    // No decision for sets, wildcards and links: their access depends on more than the ref.
    const verdict = !h.decision ? 'not checked' : !h.decision.allowed ? `denied (${h.decision.reason ?? 'no reason'})` : h.decision.conditional ? 'allowed on conditions' : 'allowed';
    lines.push(`${subjectText(h.subject)}\t${verdict}\t${via}`);
  }
  return lines;
}

export async function everythingHeldBy(bearer: string, userId: string, now = new Date()): Promise<string[]> {
  const lines: string[] = [];
  for await (const a of rows<Assignment>(bearer, '/assignments', { subject: `user:${userId}`, includeExpired: 'true', limit: '200' })) {
    const expired = a.expiresAt != null && new Date(a.expiresAt) <= now;
    lines.push(`${a.id}\t${a.role}@${refText(a.scope)}\t${a.expiresAt ?? 'no expiry'}${expired ? ' (expired)' : ''}`);
  }
  return lines;
}

export async function openLinks(bearer: string, resource: string): Promise<Link[]> {
  const links: Link[] = [];
  for await (const link of rows<Link>(bearer, '/links', { scope: resource })) links.push(link);
  return links;
}
```

Run it for one permission on one project:

```ts
const report = await holdersReport(token, 'project:p1', 'project:edit');
```

## How it works

```mermaid
sequenceDiagram
  participant S as Review script
  participant R as AuthzAdminController
  participant A as AuthzAdmin
  participant M as RbacAdminReader
  S->>R: GET /holders?scope=project:p1&permission=project:edit
  R->>A: list(reviewer, holders query)
  A->>A: authz:holders.read at project:p1
  A->>M: holders on project:p1, its ancestors and $global
  M->>M: roles that grant the permission, their live assignments
  M->>M: fresh inspect() per principal on the page
  M-->>A: items, total, next
  A-->>S: 200 with the rows, the next page in Link
```

- The holders list walks the path a check walks: assignments on the resource, on every ancestor (the org above a project) and on `$global`. A subject that holds the permission through several assignments appears once, with one `via` entry each.
- `decision` comes from `AuthzService.inspect()`, a check that is never audited or cached. It shows a deny role or a rule that cancels a grant, which the assignment rows alone do not.
- `GET /authz/assignments` with `subject` and no `scope` is checked at `$global`; with `scope` it is checked there. The holders query needs its `scope`.
- A list never carries a link token or its hash.

The full query reference: [Holders](../../authz/13-holders.md) and [Admin routes: request encodings](../01-admin-routes.md#request-encodings).

## Variations

- **A team's grants.** `subject=set:team.member@team:t1` lists the roles granted to the members of team `t1` as one subject set.
- **One role only.** `role=project.admin` on `GET /authz/assignments` lists the admins of a scope.
- **Rules and policies.** `GET /authz/rules?scope=project:p1` and `GET /authz/policies?scope=project:p1` list what narrows or adds access beyond roles. Policies need `@spinajs/authz-abac` and page by `offset` only.
- **Clean up after the review.** Revoke a finding by its assignment id (`DELETE /authz/assignments/:id`) or a link by its id (`DELETE /authz/links/:id`), with the review ticket as `reason` ([Manage project members from an admin screen](02-manage-members-from-an-admin-screen.md)).
- **Why is someone denied?** The `reason` of a denied holder is the deny code; authz-http's [explain route](../../authz-http/09-explain.md) shows the full trace outside production.

## Pitfalls

- **Not every grant is a row.** The holders list leaves out config roles (`anonymousRoles`, `serviceRoles`), `owner` and `self` relations and ABAC permits. A review that must cover them also reads the role and policy config.
- **Holders pages are expensive.** Each page runs one fresh check per principal on it. The RBAC reader refuses `limit` above `100` with `400 invalid_query`; keep pages small and do not poll.
- **`authz:holders.read` discloses a lot.** It shows assignment ids, roles and scopes on every ancestor, set members and other principals' deny reasons. Grant it to reviewers, not to every project admin, when that matters.
- **The decision knows no session.** It is built from the principal's ref, so a deny that rests on MFA, time or IP shows as denied.
- **No audit log route.** The routes list current state. Who changed what, with which `reason`, is in the `admin` entries of the authz audit ([Audit](../../authz/11-audit.md)).

## See also

- [Holders](../../authz/13-holders.md)
- [Role assignments](../03-role-assignments.md)
- [Share links](../04-share-links.md)
- [Find out why a check denied](../../authz/recipes/05-find-out-why-a-check-denied.md) in the authz recipes
