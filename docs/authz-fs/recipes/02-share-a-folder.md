# Share a folder with a user or a team for a set time

Let the user who creates a folder own it, and let the owner give a colleague or a whole team read or write access to it, with an end date. The rights live in the `fs_acl` table as owner, editor and viewer rows; role grants decide what each relation may do.

## When to use

- Users share a project folder, an album or a report with chosen people, not with everyone.
- Access must end on its own: a contractor for a month, a reviewer for a week.
- Only the creator of a file may delete it, even in a folder others write to.

## What you need

- Packages: `@spinajs/authz-fs`, `@spinajs/authz`, `@spinajs/authz-rbac`, `@spinajs/fs`, `@spinajs/orm`
- The checked filesystem and the private folders of [Give every user a private folder](01-private-folder-per-user.md).
- The `fs_acl` table: the package's migrations create it on `authz.fsAcl.connection` (default `default`) ([File ACL](../03-file-acl.md#schema)).
- For team shares, team memberships as RBAC subject sets, for example from `@spinajs/teams` ([Teams, groups and other subject sets](../../authz-rbac/04-assigning-roles.md#teams-groups-and-other-subject-sets)).

## Steps

1. Turn on `stampOwner`: a path an action creates gets an `owner` row for the principal that created it. Then turn relations into permissions with relation grants. The owner gets every `fs:*` permission, `fs:manage` included, so the owner may share.

```ts
// src/config/documents.ts
import { join } from 'node:path';

const own = { type: 'dir', id: 'documents:users/{principal.id}' };
const everywhere = [{ type: 'fs', id: 'documents' }];

export default {
  fs: {
    providers: [{ service: 'fsNative', name: 'documents', basePath: join(process.cwd(), 'data', 'documents') }],
  },
  authz: {
    models: ['RbacModel'],
    fs: {
      documents: { mode: 'enforce', stampOwner: true },
    },
    rbac: {
      defaultRoles: ['user'],
      roles: {
        user: {
          grants: [
            { permission: 'fs:read', on: [own] },
            { permission: 'fs:write', on: [own] },
            { permission: 'fs:list', on: [own] },
            { permission: 'fs:delete', on: [own] },
            { permission: 'fs:*', relation: 'owner', on: everywhere },
            { permission: 'fs:write', relation: 'editor', on: everywhere },
            { permission: 'fs:read', relation: 'editor', on: everywhere },
            { permission: 'fs:list', relation: 'editor', on: everywhere },
            { permission: 'fs:read', relation: 'viewer', on: everywhere },
            { permission: 'fs:list', relation: 'viewer', on: everywhere },
          ],
        },
      },
    },
  },
};
```

2. Create the folder through the provider. `mkdir` of a new folder stamps its creator as the owner.
3. Share it with `FsAcl` as the current user. `grant` checks `fs:manage` on the folder first, then writes the row; `expiresAt` ends the access.
4. List the rows of the folder to show who has access, and revoke a row to end a share early.

```ts sample
import { authz } from '@spinajs/authz';
import { FsAcl } from '@spinajs/authz-fs';
import type { FsAclRow } from '@spinajs/authz-fs';
import { subjectKeyOf } from '@spinajs/authz-rbac';
import { DI } from '@spinajs/di';
import { getFs } from '@spinajs/fs';

const folderOf = (name: string) => `users/${authz().current().id}/${name}`;

export async function createProject(name: string): Promise<void> {
  await getFs('documents').mkdir(folderOf(name));
}

export async function shareProject(name: string, colleagueId: string, relation: 'viewer' | 'editor', days: number): Promise<void> {
  const until = new Date(Date.now() + days * 24 * 3600 * 1000);
  await DI.resolve(FsAcl).grant('documents', folderOf(name), { type: 'user', id: colleagueId }, relation, { expiresAt: until });
}

export async function whoHasAccess(name: string): Promise<{ who: string; relation: string; until?: Date }[]> {
  const rows: readonly FsAclRow[] = await DI.resolve(FsAcl).list('documents', folderOf(name));
  return rows.map((row) => ({ who: subjectKeyOf(row.subject), relation: row.relation, until: row.expiresAt }));
}

export async function stopSharing(name: string, colleagueId: string, relation: 'viewer' | 'editor'): Promise<void> {
  await DI.resolve(FsAcl).revoke('documents', folderOf(name), { type: 'user', id: colleagueId }, relation);
}
```

5. The colleague reads the folder by its path. No code checks the share: `AuthzFsMiddleware` finds the `viewer` row and the relation grant allows `fs:read`.

```ts sample
import { getFs } from '@spinajs/fs';

export async function openSharedFile(ownerId: string, project: string, file: string): Promise<string> {
  return (await getFs('documents').read(`users/${ownerId}/${project}/${file}`, 'utf-8')).toString();
}
```

## How it works

1. A row `(fs, path, subject, relation)` covers the path and everything under it. A file `users/7/apollo/plan.txt` is covered by rows at `users/7/apollo/plan.txt`, `users/7/apollo`, `users/7` and the root `''`.
2. A relation grant answers a check on a file with a conditional allow. `AuthzFsMiddleware` passes the path's row as the subject of every check, so `FsAclRelation` settles it: it asks the `FileAclStore` once for a live row of that relation on the path chain, for any subject key of the caller (the user, `user:*`, and the subject sets the user belongs to).
3. The file ACL follows the files: `rm` drops the rows of what it removed, `move` and `rename` carry them to the new path, `copy` and `upload` copy no rows and, with `stampOwner`, give the new file an owner row. A shared folder moved elsewhere stays shared.
4. An expired row stops counting at `expiresAt`; it stays in the table and in `list` until revoked.

Details: [File ACL](../03-file-acl.md), [Relation grants](../04-relation-grants.md), [Managing ACL rows](../05-managing-acl-rows.md).

## Variations

- **Share with a team.** The subject is a subject set: every member of the team holds the relation while the membership lasts.

```ts sample
import { FsAcl } from '@spinajs/authz-fs';
import { DI } from '@spinajs/di';

export async function shareWithTeam(folder: string, teamId: string): Promise<void> {
  await DI.resolve(FsAcl).grant('documents', folder, { set: { role: 'team.member', scope: { type: 'team', id: teamId } } }, 'editor');
}
```

- **Share with every user.** `{ type: 'user', id: '*' }` is every principal of type `user`; `anonymous` and `link` principals hold no relation.
- **Your own relations.** `authz.fsAcl.relations` replaces `editor` and `viewer` with names of your own, such as `['owner', 'reviewer']`; `owner` is always served. `grant` refuses a relation outside the list with `AuthzConfigError`.
- **Owner may delete, others only add.** Give a shared folder a plain `fs:write` grant and `fs:delete` only through `relation: 'owner'`: everyone adds files, and each file can be removed only by whoever created it. Others can still overwrite it: `fs:write` covers changes too.
- **Rows from system code.** A sign-up flow or an import writes rows without a `fs:manage` check through the `FileAclStore` itself (`DI.resolve(FileAclStore)`), or through `FsAcl` inside `authz().runAs(SYSTEM, ...)` ([ACL store](../07-acl-store.md)).
- **Rows somewhere else.** Set `authz.fsAcl.connection` to keep `fs_acl` on another ORM connection, or register your own `FileAclStore` ([ACL store](../07-acl-store.md#fileaclstore-custom-implementation)).

## Pitfalls

- **Owners with `fs:*` may hand out `owner`.** `fs:manage` lets the holder grant any configured relation. Grant owners an explicit list (`fs:read`, `fs:write`, `fs:delete`, ...) without `fs:manage` when they must not share.
- **A relation grant does not cover creation.** A new path has no row yet, so creating a file needs a grant without a relation (here the private folder) or an `editor` row on a parent folder.
- **A share on a path that does not exist yet is lost.** When the path is created through a checked filesystem, its stale rows are cleared first. Create the folder, then share it.
- **`stampOwner` stamps definite allows only.** In `audit` a denied or conditional action creates no owner row.
- **A team membership change can lag.** Subject sets come through the RBAC assignment cache and may follow a membership change only after its TTL.

## See also

- [File ACL](../03-file-acl.md)
- [Relation grants](../04-relation-grants.md)
- [Managing ACL rows](../05-managing-acl-rows.md)
- [Give every user a private folder](01-private-folder-per-user.md)
- [Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md)
