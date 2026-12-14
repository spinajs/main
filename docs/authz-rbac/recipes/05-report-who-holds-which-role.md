# Report who holds which role

List every role that reaches one user, the ones granted to the user directly and the ones granted to the groups (subject sets) the user belongs to, with who granted each one and when it expires. Then ask the model which roles the user holds everywhere right now.

## When to use

- A periodic access review asks for each person's roles, their grantor and their expiry.
- A user leaves, and you need everything they hold before you revoke it.
- Support must answer "why can this user see that org?" without reading SQL.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-rbac`
- An auditor principal holding `authz:assignments.read` at `$global`. The core registers no `authz:*` permission: declare it and give it to a role.

```ts sample
const config = {
  authz: {
    permissions: {
      'authz:assignments.read': {},
      'authz:holders.read': { types: ['org', 'project'] },
    },
    rbac: {
      roles: {
        auditor: { scopeTypes: ['$global'], grants: ['authz:assignments.read', 'authz:holders.read'] },
      },
    },
  },
};

export default config;
```

## Steps

1. Find the subjects that speak for the user: `RbacService.subjectKeysOf(principal)` returns the user's own key, the `user:*` wildcard and the key of every set the user is a member of, nested sets included. `parseSetKey` turns a set key back into a subject.
2. List the assignments of each subject with `authz().admin().list(auditor, { kind: 'assignments', subject, includeExpired: true })`. Follow `next` as `page.after` until a page has none.
3. Ask `RbacService.rolesOf(principal)` for the roles the user holds at `$global` now, after expiry, rules and ceilings, with the effective rank of each ladder role.

```ts sample
import { DI } from '@spinajs/di';
import { authz, principalKey } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { RbacService, parseSetKey } from '@spinajs/authz-rbac';
import type { Assignment, AssignmentSubject, RoleHolding } from '@spinajs/authz-rbac';

export interface RoleLine {
  readonly role: string;
  readonly scope: string;
  readonly through: string;
  readonly grantedBy?: string;
  readonly expiresAt?: Date | null;
  readonly expired: boolean;
}

const refText = (r: { type: string; id?: string }): string => (r.id === undefined ? r.type : `${r.type}:${r.id}`);
const subjectText = (s: AssignmentSubject): string => ('set' in s ? `members of ${s.set.role} at ${refText(s.set.scope)}` : principalKey(s));

const asPrincipal = (userId: string): Principal => ({ type: 'user', id: userId, authenticated: true, source: 'audit', attributes: {} });

async function assignmentsOf(auditor: Principal, subject: AssignmentSubject): Promise<Assignment[]> {
  const rows: Assignment[] = [];
  let after: string | undefined;
  do {
    const page = await authz().admin().list(auditor, {
      kind: 'assignments',
      subject,
      includeExpired: true,
      page: { limit: 200, offset: 0, ...(after === undefined ? {} : { after }) },
    });
    rows.push(...(page.items as readonly Assignment[]));
    after = page.next;
  } while (after !== undefined);
  return rows;
}

/** Every assignment row that reaches the user: its own, the user:* wildcard's and its sets'. */
export async function roleReport(auditor: Principal, userId: string, now = new Date()): Promise<RoleLine[]> {
  const rbac = await DI.resolve(RbacService);
  const keys = await rbac.subjectKeysOf(asPrincipal(userId));
  const subjects: AssignmentSubject[] = [{ type: 'user', id: userId }, { type: 'user', id: '*' }, ...keys.flatMap((k) => parseSetKey(k) ?? [])];

  const lines: RoleLine[] = [];
  for (const subject of subjects) {
    for (const a of await assignmentsOf(auditor, subject)) {
      lines.push({
        role: a.role,
        scope: refText(a.scope),
        through: subjectText(subject),
        ...(a.grantedBy ? { grantedBy: principalKey(a.grantedBy) } : {}),
        expiresAt: a.expiresAt ?? null,
        expired: a.expiresAt != null && a.expiresAt <= now,
      });
    }
  }
  return lines;
}

/** Live rows that end within `days`: candidates for a renewal reminder. */
export function expiringSoon(lines: readonly RoleLine[], days: number, now = new Date()): RoleLine[] {
  const limit = now.getTime() + days * 24 * 3600 * 1000;
  return lines.filter((l) => !l.expired && l.expiresAt != null && l.expiresAt.getTime() <= limit);
}

/** The roles the user holds everywhere now; config roles (anonymousRoles, serviceRoles) included. */
export async function globalRoles(userId: string): Promise<readonly RoleHolding[]> {
  const rbac = await DI.resolve(RbacService);
  return rbac.rolesOf(asPrincipal(userId));
}
```

## How it works

- `AuthzAdmin.list` checks `authz:assignments.read` at the query's `scope` or at `$global` when the query has none, then asks `RbacAdminReader`. It reads `AdminAssignmentStore.find`, which matches the subject exactly, orders by creation time and id, and pages by `{ limit, offset }` or by the keyset cursor `after`. A page with `after` must keep `offset` at `0`.
- A query by subject never follows sets: a role granted to a department set is a row of the set, not of its members. That is why step 1 asks the model for the sets first.
- `subjectKeysOf` reads the same subjects a check reads: the principal, its type wildcard and its live set memberships through `MembershipStore`. Under a principal's `ceiling.roles` it drops the sets the ceiling does not pass.
- `rolesOf(principal)` runs the first steps of a check at `$global` and returns one `RoleHolding` per live assignment: `role`, `scope`, `assignment` id, `source` and `effectiveRole`, the rank left after `cap` rules. `{ ceiling: false }` returns the roles before the principal's `ceiling.roles`, as a role switch offers them.
- `grantedBy` is the actor that granted the row; granting the same subject, role and scope again replaces it, together with tags and expiry.

See [Assigning roles](../04-assigning-roles.md) and [`RbacService`](../05-check-resolution.md#rbacservice).

## Variations

- **Who holds a permission on one resource.** `list(auditor, { kind: 'holders', scope, permission, expandSets: true })` walks the resource, its ancestors and `$global`, expands sets and adds a fresh decision per person; it needs `authz:holders.read` at the resource ([Holders](../../authz/13-holders.md)).
- **One scope or one role.** Add `scope` (checked there instead of `$global`) or `role` to the assignments query: `{ kind: 'assignments', scope: { type: 'org', id: 'acme' }, role: 'org.owner' }` lists the owners of one org.
- **Over HTTP.** `@spinajs/authz-http-admin` serves the same queries as `GET /authz/assignments` and `GET /authz/holders` ([Role assignments](../../authz-http-admin/03-role-assignments.md)).
- **Who changed what.** Every committed admin command writes an `admin` audit entry with the actor, the command and the batch `reason` ([Audit](../../authz/11-audit.md)); `DbDecisionAudit` keeps them in a table ([Database audit](../../authz-orm/08-database-audit.md)). For every version of every row, track `AssignmentRecord` with `registerHistory` of [`@spinajs/orm-history`](../../orm-history/01-tracking-models.md).
- **Why is one check denied?** `npx spinajs authz:explain user:42 invoice:approve invoice:1001` prints the roles per ladder, the reason and the trace ([CLI commands](../13-cli-commands.md)).

## Pitfalls

- **Config roles are not rows.** `anonymousRoles` and `serviceRoles` never appear in an assignments list or a holders list; `rolesOf` shows them.
- **A row of a deny role takes access away.** Report deny roles apart; the role names alone do not say which ones subtract.
- **`rolesOf` at a resource needs ancestors.** Without a context it rejects with `AuthzConfigError` unless the model was given the `ancestors` option (`RbacOptions` with `service.ancestors`, see [Options of the DI-built model](../README.md#options-of-the-di-built-model)). At `$global` it needs none.
- **The built principal carries no session.** Roles that a `ceiling`, a token or a role switch would narrow show in full; pass the real principal when you have it.
- **`includeExpired: true` also lists rows that grant nothing.** Mark them, as `expired` does above, instead of counting them as access.

## See also

- [Assigning roles](../04-assigning-roles.md)
- [How a check resolves](../05-check-resolution.md)
- [Find out why a check denied](../../authz/recipes/05-find-out-why-a-check-denied.md) in the authz recipes
- [Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md) in the authz recipes
