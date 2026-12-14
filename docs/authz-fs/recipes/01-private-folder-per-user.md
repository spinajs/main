# Give every user a private folder

Keep each user's files in `users/<id>` of one filesystem and let only that user read, write, list and delete them. The rule lives in the role configuration, and every file action of every caller is checked: application code, background jobs, other packages.

## When to use

- Users keep documents, notes or exports that nobody else may see.
- One filesystem holds the files of many users, and a path built from user input must not reach another user's folder.
- You add checks to a filesystem that is already in use and want to see what they would refuse before they refuse it.

## What you need

- Packages: `@spinajs/authz-fs`, `@spinajs/authz`, `@spinajs/authz-rbac`, `@spinajs/fs`
- A provider for the files in `fs.providers` ([Providers and configuration](../../fs/01-providers-and-configuration.md)).
- The RBAC model active and its tables migrated, or memory stores for a first try ([Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md)).
- A principal for the caller. In an HTTP app `@spinajs/authn` and `@spinajs/authz-http` set it for the request.

## Steps

1. Add the provider and turn the checks on for it. `audit` checks every action and logs what `enforce` would refuse, without refusing it.
2. Give the `user` role the `fs:*` permissions on its own folder. `{principal.id}` is replaced by the id of the caller, so the grant on `documents:users/{principal.id}` covers that folder and everything under it, and nothing else.

```ts
// src/config/documents.ts
import { join } from 'node:path';

export default {
  fs: {
    providers: [{ service: 'fsNative', name: 'documents', basePath: join(process.cwd(), 'data', 'documents') }],
  },
  authz: {
    models: ['RbacModel'],
    fs: {
      documents: { mode: 'audit' },
    },
    rbac: {
      defaultRoles: ['user'],
      roles: {
        user: {
          grants: [
            { permission: 'fs:read', on: [{ type: 'dir', id: 'documents:users/{principal.id}' }] },
            { permission: 'fs:write', on: [{ type: 'dir', id: 'documents:users/{principal.id}' }] },
            { permission: 'fs:list', on: [{ type: 'dir', id: 'documents:users/{principal.id}' }] },
            { permission: 'fs:delete', on: [{ type: 'dir', id: 'documents:users/{principal.id}' }] },
          ],
        },
      },
    },
  },
};
```

3. Import `@spinajs/authz-fs` once, before the first file action, and use the provider as usual. The code never checks anything itself.

```ts sample
import { authz } from '@spinajs/authz';
import '@spinajs/authz-fs';
import { getFs } from '@spinajs/fs';

const home = () => `users/${authz().current().id}`;

export async function saveNote(name: string, text: string): Promise<void> {
  await getFs('documents').write(`${home()}/notes/${name}`, text);
}

export async function readNote(name: string): Promise<string> {
  return (await getFs('documents').read(`${home()}/notes/${name}`, 'utf-8')).toString();
}

export async function listNotes(): Promise<string[]> {
  return getFs('documents').list(`${home()}/notes`);
}

export async function deleteNote(name: string): Promise<void> {
  await getFs('documents').rm(`${home()}/notes/${name}`);
}
```

4. Run the app in `audit` and read the warnings. Each action `enforce` would refuse logs one line, such as `authz.fs.documents: user:42 lacks fs:read on file:documents:users/7/notes/plan.txt (no_access); allowed in audit mode`.
5. When the warnings show only what you mean to refuse, set `mode: 'enforce'`. A refused action now throws `AccessDenied`, which `@spinajs/http` answers with 403, and no IO runs.

## How it works

```mermaid
sequenceDiagram
  participant Code as Your code
  participant P as Provider documents
  participant M as AuthzFsMiddleware
  participant A as AuthzService
  Code->>P: read('users/42/notes/plan.txt')
  P->>M: before(ctx)
  M->>A: assert(user 42, fs:read, file documents:users/42/notes/plan.txt)
  A-->>M: allowed by the grant on dir documents:users/42
  P->>P: doRead
  P-->>Code: content
```

- Importing the package registers `AuthzFsMiddleware`, an `FsMiddleware` of `@spinajs/fs`. The provider runs it inside every public method, so no caller can skip it.
- A path is the ref `{ type: 'file' | 'dir', id: '<fs>:<path>' }`, normalised the way the provider normalises it, so `users/42/../7/a.txt` is checked as `users/7/a.txt`. The ancestors of a ref are its parent directories, then `{ type: 'fs', id: 'documents' }`; a grant on any of them covers the path.
- `fs:read` and `fs:write` imply `fs:stat`, so `exists` and `stat` need no grant of their own.
- A filesystem without an `authz.fs` entry is not checked at all.

Details: [Checks on file actions](../02-checks-on-file-actions.md), [Access modes and configuration](../01-access-modes-and-configuration.md).

## Variations

- **Background jobs.** A job runs without a request, as `UNATTENDED`, and every check denies it. Run the job body as `SYSTEM`, which is never checked, or as the user it works for ([Run code without a signed-in user](../../authz/recipes/03-run-code-without-a-user.md)).

```ts sample
import { SYSTEM, authz } from '@spinajs/authz';
import '@spinajs/authz-fs';
import { getFs } from '@spinajs/fs';

export async function removeAccountFiles(userId: string): Promise<void> {
  await authz().runAs(SYSTEM, 'gdpr:erase-account-files', async () => {
    await getFs('documents').rm(`users/${userId}`);
  });
}
```

- **Hide what a user may not see in a listing.** With `list: 'each'`, `list` also checks `fs:stat` on every entry and drops the ones without it (`audit` keeps them and warns). The default `dir` checks only `fs:list` on the directory.
- **Checks in another domain.** `authz.fs.documents.domain` runs the checks in a domain of `authz.domains`, for example one per tenant application ([Domains](../../authz/05-domains.md)).
- **Owners and sharing.** To let users share a folder of theirs with others, add owner rows and relation grants: [Share a folder for a set time](02-share-a-folder.md).

## Pitfalls

- **A provider without an entry is open.** Checks run only for filesystems named in `authz.fs`. Add an entry for each filesystem that holds user files.
- **An entry without `mode` is refused**, and so is an unknown key: a typo never turns the checks off silently.
- **`{principal.id}` must be one path segment.** An id with a `/`, or one that is `.` or `..`, matches nothing, so such a user gets no folder. User ids from `@spinajs/users` are UUIDs.
- **`defaultRoles` applies to new users only.** Give the role to existing users with `npx spinajs authz:assign user:<uuid> user` or `AuthzAdmin`.
- **A provider with per-tenant paths cannot be checked.** `fsTenant` of `@spinajs/tenancy/fs` throws `AuthzConfigError` in `audit` and `enforce`; keep its mode `off` ([ACL store](../07-acl-store.md#important-behaviour)).

## See also

- [Access modes and configuration](../01-access-modes-and-configuration.md)
- [Checks on file actions](../02-checks-on-file-actions.md)
- [Audit and refuse file actions with a middleware](../../fs/recipes/04-middleware.md)
- [Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md)
