# Inherit access from a parent folder

Share a folder once and everyone who can view it can view every document and subfolder inside, at any depth. A `parent` tuple links each document or folder to its folder, and the arrow rewrite `parent->view` follows it. Moving a document is one batch that swaps its `parent` tuple.

## When to use

- Documents live in folders, projects or workspaces, and access given on the container must reach what it holds.
- Folders nest, and a grant high in the tree covers everything below it.
- People also get access to single documents, next to what their folders give them.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-rebac`
- The model registered and the admin set up as in [Share documents with people and groups](01-share-documents-with-people-and-groups.md).

## Steps

1. Add a `folder` namespace and a `parent` relation on both types. `'parent->view'` reads the `parent` tuples of the object and checks `view` on each folder they name, which in turn follows its own parent.

```ts
// config/authz.ts
export default {
  authz: {
    models: ['AppRebacModel'],
    permissions: { 'doc:read': {}, 'doc:update': {}, 'doc:share': {}, 'folder:read': {}, 'folder:update': {}, 'folder:share': {} },
    admin: {
      permissions: { 'tuple.*': { doc: 'doc:share', folder: 'folder:share' } },
    },
    rebac: {
      permissions: {
        'doc:read': 'doc#view', 'doc:update': 'doc#edit', 'doc:share': 'doc#share',
        'folder:read': 'folder#view', 'folder:update': 'folder#edit', 'folder:share': 'folder#share',
      },
      namespaces: {
        group: { relations: { member: ['user'] } },
        folder: {
          relations: { parent: ['folder'], owner: ['user'], editor: ['user', 'group#member'], viewer: ['user', 'group#member'] },
          permissions: {
            share: { union: ['owner', 'parent->share'] },
            edit: { union: ['owner', 'editor', 'parent->edit'] },
            view: { union: ['edit', 'viewer', 'parent->view'] },
          },
        },
        doc: {
          relations: { parent: ['folder'], owner: ['user'], editor: ['user', 'group#member'], viewer: ['user', 'group#member'] },
          permissions: {
            share: { union: ['owner', 'parent->share'] },
            edit: { union: ['owner', 'editor', 'parent->edit'] },
            view: { union: ['edit', 'viewer', 'parent->view'] },
          },
        },
      },
    },
  },
};
```

2. Write the `parent` tuple when a document or folder is created, next to its owner. The subject is the folder itself (`{ type: 'folder', id }`), not a subject set.
3. Move a document by deleting the old `parent` tuple and writing the new one in one batch, after checking that the caller may edit the target folder.

```ts sample
import { AuthzAdminFailure, SYSTEM, authz } from '@spinajs/authz';
import type { AuthzCommand, Principal } from '@spinajs/authz';
import type { Tuple } from '@spinajs/authz-rebac';
import '@spinajs/authz-rebac';

type Kind = 'doc' | 'folder';

const parentOf = (kind: Kind, id: string, folderId: string): Tuple => ({ object: { type: kind, id }, relation: 'parent', subject: { type: 'folder', id: folderId } });
const ownerOf = (kind: Kind, id: string, userId: string): Tuple => ({ object: { type: kind, id }, relation: 'owner', subject: { type: 'user', id: userId } });

async function run(actor: Principal, commands: AuthzCommand[], reason: string): Promise<void> {
  const results = await authz().admin().execute(actor, commands, { reason });
  for (const r of results) {
    if (!r.ok) throw new AuthzAdminFailure(r.error.code, r.error.message, r.error.field);
  }
}

export async function created(kind: Kind, id: string, folderId: string | null): Promise<void> {
  const me = authz().current();
  if (folderId !== null) await authz().assert(me, 'folder:update', { type: 'folder', id: folderId });
  const commands: AuthzCommand[] = [{ kind: 'tuple.write', tuple: ownerOf(kind, id, me.id) }];
  if (folderId !== null) commands.push({ kind: 'tuple.write', tuple: parentOf(kind, id, folderId) });
  await run(SYSTEM, commands, `${kind} created`);
}

export async function moveDoc(docId: string, fromFolder: string, toFolder: string): Promise<void> {
  const me = authz().current();
  await authz().assert(me, 'folder:update', { type: 'folder', id: toFolder });
  await run(
    me,
    [
      { kind: 'tuple.delete', tuple: parentOf('doc', docId, fromFolder) },
      { kind: 'tuple.write', tuple: parentOf('doc', docId, toFolder) },
    ],
    'doc moved',
  );
}
```

4. Check the document as usual: `authz().assert(me, 'doc:read', { type: 'doc', id })`. The test below shows a grant on a top folder reaching a document two folders down, and a direct share living next to it.

```ts sample
import { fakeModelInitContext, userPrincipal } from '@spinajs/authz-testing';
import { MemoryTupleStore, RebacModel } from '@spinajs/authz-rebac';
import type { Membership, NamespaceDef, Tuple } from '@spinajs/authz-rebac';

const item: NamespaceDef = {
  relations: { parent: ['folder'], owner: ['user'], editor: ['user', 'group#member'], viewer: ['user', 'group#member'] },
  permissions: {
    share: { union: ['owner', 'parent->share'] },
    edit: { union: ['owner', 'editor', 'parent->edit'] },
    view: { union: ['edit', 'viewer', 'parent->view'] },
  },
};

const t = (type: string, id: string, relation: string, subject: Tuple['subject']): Tuple => ({ object: { type, id }, relation, subject });

export async function inheritance(): Promise<Record<string, Membership>> {
  const store = new MemoryTupleStore([
    // company/ > company/sales/ > company/sales/2027/ > forecast
    t('folder', 'sales', 'parent', { type: 'folder', id: 'company' }),
    t('folder', 'sales-2027', 'parent', { type: 'folder', id: 'sales' }),
    t('doc', 'forecast', 'parent', { type: 'folder', id: 'sales-2027' }),
    t('folder', 'company', 'viewer', { object: { type: 'group', id: 'staff' }, relation: 'member' }),
    t('folder', 'sales', 'editor', { type: 'user', id: 'maria' }),
    t('doc', 'forecast', 'viewer', { type: 'user', id: 'auditor' }),
    t('group', 'staff', 'member', { type: 'user', id: 'tom' }),
  ]);
  const model = new RebacModel({ store, namespaces: { group: { relations: { member: ['user'] } }, folder: item, doc: item }, permissions: { 'doc:read': 'doc#view', 'doc:update': 'doc#edit' } });
  await model.init(fakeModelInitContext({ model: 'rebac', permissions: [{ name: 'doc:read', types: ['doc'] }, { name: 'doc:update', types: ['doc'] }] }));

  const forecast = { type: 'doc', id: 'forecast' };
  return {
    'tom reads': await model.check(forecast, 'view', userPrincipal('tom')), // member: staff views company/
    'tom edits': await model.check(forecast, 'edit', userPrincipal('tom')), // not
    'maria edits': await model.check(forecast, 'edit', userPrincipal('maria')), // member: editor of sales/
    'auditor reads': await model.check(forecast, 'view', userPrincipal('auditor')), // member: direct share
    'auditor reads sales/': await model.check({ type: 'folder', id: 'sales' }, 'view', userPrincipal('auditor')), // not: access flows down only
  };
}
```

## How it works

```mermaid
flowchart LR
  forecast["doc:forecast"] -- parent --> s27["folder:sales-2027"]
  s27 -- parent --> sales["folder:sales"]
  sales -- parent --> company["folder:company"]
  company -- viewer --> staff["members of group:staff"]
  staff -- member --> tom["user:tom"]
```

1. `doc:read` on `doc:forecast` maps to `doc#view`: `edit`, `viewer` or `parent->view`.
2. `parent->view` reads `doc:forecast#parent`, finds `folder:sales-2027` and checks `view` there, one hop deeper. The same rewrite repeats up to `folder:company`.
3. At `folder:company`, `viewer` holds the subject set `group:staff#member`, one more hop: `tom` is a member, so the check ends with `member`.
4. Every arrow and subject set adds one hop. The walk stops at `authz.rebac.limit.maxDepth` (8 by default). A check whose only proof is deeper is not a plain denial: it votes an error (`model_error`) and fails closed. Raise the limit for deep trees.

Only an object subject (`{ type: 'folder', id }`) is followed by an arrow; a subject set in `parent` is ignored. See [The ReBAC model](../01-rebac-model.md#limits) and [Namespaces](../02-namespaces.md#rewrites).

## Variations

- **Deeper trees.** `authz.rebac.limit: { maxDepth: 16 }` (or the `limit` option of `RebacModel`). `maxCalls` (10000 by default) caps the work of one check.
- **Workspaces above folders.** Add a `workspace` namespace and admit it in `folder#parent` (`parent: ['folder', 'workspace']`). The workspace must define every name the arrows compute (`view`, `edit`, `share`), or the boot fails.
- **A grant that ends.** A `parent` tuple may carry a caveat (`'folder with not_expired'`), so a document stays in a shared folder only until a date ([Conditional tuples](../06-conditional-tuples.md#a-time-bound-share)).
- **Forgetting deleted objects.** `authz().admin().forgetScope(actor, { type: 'folder', id })` removes the folder's tuples and every tuple that names it, so a new folder that reuses the id inherits nothing. `@spinajs/authz-orm` sends it for a deleted `@AccessResource` row ([Tuple administration](../05-tuple-administration.md#scopeforget)).

## Pitfalls

- **The app owns the `parent` tuples.** A `folder_id` column on the documents table is not read by ReBAC. Write the tuple in the flow that sets the column, and on a move swap it in one batch; a document with two `parent` tuples inherits from both folders.
- **The arrow must find its name on the parent.** `'parent->share'` on `doc` fails the boot when `folder` has no `share`.
- **The command checks one object.** With `'tuple.*': { doc: 'doc:share' }`, a move needs `doc:share` on the document and nothing on either folder. Check the target folder yourself, as `moveDoc` does.
- **Cycles end quietly.** A folder that is its own ancestor (`a` in `b`, `b` in `a`) grants nothing through the loop and raises no error. Refuse such moves in your code.

## See also

- [Share documents with people and groups](01-share-documents-with-people-and-groups.md)
- [List the documents a user can open](04-list-the-documents-a-user-can-open.md)
- [Authorize objects that live outside your database](../../authz/recipes/07-authorize-resources-outside-the-orm.md) in authz: the same inheritance with roles on ancestors instead of tuples
- [Assigning roles](../../authz-rbac/04-assigning-roles.md) in authz-rbac: roles on a folder scope, when access follows a fixed role set
