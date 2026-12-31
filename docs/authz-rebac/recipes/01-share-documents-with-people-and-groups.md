# Share documents with people and groups

A document owner shares it with a colleague as viewer, with a whole group as editor, and changes or removes those shares later, as in Google Docs. Each share is one relation tuple (`doc:plan#viewer@user:bob`); the namespaces say what each relation lets its holders do.

## When to use

- Access is granted per object by the people who work on it, not by an administrator assigning roles.
- A share names a user or a group, and group members gain or lose access as membership changes.
- Roles on an object are ordered: an owner can do what an editor can, an editor what a viewer can.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-rebac`, `@spinajs/di`
- The `authz_rebac_tuple` table: run the package migrations on the `authz` connection ([Tuple stores](../03-tuple-stores.md#dbtuplestore)).
- An admin guard for `AuthzAdmin` (`authz.admin.guard.service`). `@spinajs/authz-rbac` ships `DefaultAdminGuard`, which lets tuple commands through ([AuthzAdmin configuration](../../authz/10-authz-admin.md#configuration)).

## Steps

1. Describe the `doc` and `group` namespaces and map your permissions onto them. `share`, `edit` and `view` are permissions computed from the three relations, so an owner never needs a second tuple to edit or read.

```ts
// config/authz.ts
export default {
  authz: {
    models: ['AppRebacModel'],
    permissions: { 'doc:read': {}, 'doc:update': {}, 'doc:share': {} },
    admin: {
      // tuple.write and tuple.delete on a doc need doc:share there, instead of authz:tuples.manage.
      permissions: { 'tuple.*': { doc: 'doc:share' } },
    },
    rebac: {
      permissions: { 'doc:read': 'doc#view', 'doc:update': 'doc#edit', 'doc:share': 'doc#share' },
      namespaces: {
        group: { relations: { member: ['user'] } },
        doc: {
          relations: { owner: ['user'], editor: ['user', 'group#member'], viewer: ['user', 'group#member'] },
          permissions: {
            share: 'owner',
            edit: { union: ['owner', 'editor'] },
            view: { union: ['edit', 'viewer'] },
          },
        },
      },
    },
  },
};
```

2. Register the model and its store at startup, before the first check boots the authz domain. The model reads `authz.rebac.*`; the store registered as `TupleStore` is also the one the tuple commands write to.

```ts sample
import { DI } from '@spinajs/di';
import { AuthorizationModel } from '@spinajs/authz';
import { DbTupleStore, RebacModel, TupleStore } from '@spinajs/authz-rebac';

export function registerRebac(): void {
  const store = new DbTupleStore();
  DI.register(() => store).as(TupleStore);

  // authz.models lists a factory by its function name.
  const AppRebacModel = () => new RebacModel();
  DI.register(AppRebacModel).as(AuthorizationModel);
}
```

3. Write the shares through `AuthzAdmin`. Each command checks the actor's permission on the document (`doc:share`, from the mapping above), runs in one transaction with the rest of the batch, drops cached decisions and emits a `TupleChanged` event. The first owner is written as `SYSTEM`: nobody can share a document that has no owner yet.

```ts sample
import { AuthzAdminFailure, SYSTEM, authz } from '@spinajs/authz';
import type { AuthzCommand, Principal } from '@spinajs/authz';
import type { Tuple, TupleSubject } from '@spinajs/authz-rebac';
import '@spinajs/authz-rebac';

export type DocRole = 'viewer' | 'editor';
export type Grantee = { readonly user: string } | { readonly group: string };

function subjectOf(to: Grantee): TupleSubject {
  return 'user' in to ? { type: 'user', id: to.user } : { object: { type: 'group', id: to.group }, relation: 'member' };
}

function share(docId: string, role: DocRole | 'owner', to: Grantee): Tuple {
  return { object: { type: 'doc', id: docId }, relation: role, subject: subjectOf(to) };
}

async function run(actor: Principal, commands: AuthzCommand[], reason: string): Promise<void> {
  const results = await authz().admin().execute(actor, commands, { reason });
  for (const r of results) {
    if (!r.ok) throw new AuthzAdminFailure(r.error.code, r.error.message, r.error.field);
  }
}

export async function docCreated(docId: string, ownerId: string): Promise<void> {
  await run(SYSTEM, [{ kind: 'tuple.write', tuple: share(docId, 'owner', { user: ownerId }) }], 'doc created');
}

export async function shareDoc(docId: string, role: DocRole, to: Grantee): Promise<void> {
  await run(authz().current(), [{ kind: 'tuple.write', tuple: share(docId, role, to) }], 'doc shared');
}

export async function changeRole(docId: string, from: DocRole, to: DocRole, who: Grantee): Promise<void> {
  await run(
    authz().current(),
    [
      { kind: 'tuple.delete', tuple: share(docId, from, who) },
      { kind: 'tuple.write', tuple: share(docId, to, who) },
    ],
    'doc role changed',
  );
}

export async function unshareDoc(docId: string, role: DocRole, who: Grantee): Promise<void> {
  await run(authz().current(), [{ kind: 'tuple.delete', tuple: share(docId, role, who) }], 'doc unshared');
}
```

4. Check access where the document is used. The permissions route to the ReBAC model like any other.

```ts sample
import { authz } from '@spinajs/authz';

export async function openDoc(docId: string): Promise<void> {
  await authz().assert(authz().current(), 'doc:read', { type: 'doc', id: docId });
  // ... load and return the document
}

export async function canEdit(docId: string): Promise<boolean> {
  const decision = await authz().check({ principal: authz().current(), permission: 'doc:update', resource: { type: 'doc', id: docId } });
  return decision.allowed;
}
```

5. Try the namespaces without a database. `MemoryTupleStore` and `RebacModel.check()` answer the same question the engine asks, so a unit test can pin down who gets what.

```ts sample
import { fakeModelInitContext, userPrincipal } from '@spinajs/authz-testing';
import { MemoryTupleStore, RebacModel } from '@spinajs/authz-rebac';
import type { Membership } from '@spinajs/authz-rebac';

export async function whoCanDoWhat(): Promise<Record<string, Membership>> {
  const plan = { type: 'doc', id: 'plan' };
  const store = new MemoryTupleStore([
    { object: plan, relation: 'owner', subject: { type: 'user', id: 'alice' } },
    { object: plan, relation: 'editor', subject: { type: 'user', id: 'carol' } },
    { object: plan, relation: 'viewer', subject: { object: { type: 'group', id: 'eng' }, relation: 'member' } },
    { object: { type: 'group', id: 'eng' }, relation: 'member', subject: { type: 'user', id: 'bob' } },
  ]);
  const model = new RebacModel({
    store,
    permissions: { 'doc:read': 'doc#view', 'doc:update': 'doc#edit', 'doc:share': 'doc#share' },
    namespaces: {
      group: { relations: { member: ['user'] } },
      doc: {
        relations: { owner: ['user'], editor: ['user', 'group#member'], viewer: ['user', 'group#member'] },
        permissions: { share: 'owner', edit: { union: ['owner', 'editor'] }, view: { union: ['edit', 'viewer'] } },
      },
    },
  });
  await model.init(fakeModelInitContext({ model: 'rebac', permissions: ['doc:read', 'doc:update', 'doc:share'].map((name) => ({ name, types: ['doc'] })) }));

  return {
    'alice shares': await model.check(plan, 'share', userPrincipal('alice')), // member
    'carol edits': await model.check(plan, 'edit', userPrincipal('carol')), // member
    'carol shares': await model.check(plan, 'share', userPrincipal('carol')), // not
    'bob reads': await model.check(plan, 'view', userPrincipal('bob')), // member, through group:eng
    'bob edits': await model.check(plan, 'edit', userPrincipal('bob')), // not
  };
}
```

## How it works

1. `authz().check()` routes `doc:read` to the model, whose permission map sends it to `doc#view`.
2. The model walks the rewrites: `view` is `edit` or `viewer`, `edit` is `owner` or `editor`. Naming a relation reads its tuples.
3. A tuple whose subject is the principal is a match. A subject set (`group:eng#member`) is checked one hop deeper: is the principal a member of `group:eng`?
4. A match votes `permitWhen: TRUE`; no match votes `FALSE` with reason `no_access`. The model only permits, never denies.

A tuple command is refused before anything is written when the namespaces cannot hold it: `doc:plan#viewer@team:x` fails with `subject_not_allowed`, an unknown relation with `unknown_relation`. Details: [The ReBAC model](../01-rebac-model.md), [Namespaces](../02-namespaces.md) and [Tuple administration](../05-tuple-administration.md).

## Variations

- **A share that expires or needs the office network.** Declare a caveat and admit `'user with not_expired'` on the relation; the tuple then carries `caveat: { name: 'not_expired', context: { 'env.until': '2026-12-31T00:00:00Z' } }` ([Conditional tuples](../06-conditional-tuples.md)).
- **Shares from an admin UI.** `import '@spinajs/authz-rebac/http'` lets `POST /authz/commands` of `@spinajs/authz-http-admin` accept `tuple.write` and `tuple.delete` ([Tuple administration](../05-tuple-administration.md#http)).
- **React to shares.** An `AuthzEventSink` receives `TupleChanged { object, relation, subject, op }` after each commit, for example to mail the person a document was shared with ([Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md)).
- **Run ReBAC next to roles.** List both models in `authz.models`; ReBAC answers only the permissions its map names ([Domains](../../authz/05-domains.md#models-by-name)).

## Pitfalls

- **Every mapped permission must be registered.** The first check throws `UnknownPermission` when `authz.rebac.permissions` names a permission nobody declared in `authz.permissions` (or registered through an adapter).
- **No "anyone with the link".** Wildcard subjects (`user:*`) are not matched. Use the share links of `@spinajs/authz-rbac` for that ([Share links](../../authz-rbac/08-share-links.md)).
- **A subject type the relation does not list grants nothing.** A tuple written to the store directly, past the command's validation, is ignored by checks if its relation does not admit its subject.
- **Write tuples through `AuthzAdmin`**, not `store.write()`: a direct write skips the permission check, the audit and the change publication, so cached decisions may keep the old answer.

## See also

- [Inherit access from a parent folder](02-inherit-access-from-a-parent-folder.md)
- [Model teams inside an organization](03-model-teams-inside-an-organization.md)
- [See who has access to an object and why](05-see-who-has-access-and-why.md)
- [Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md) in authz
- [What it compiles to](../README.md#what-it-compiles-to): the namespaces in the policy IR ([`@spinajs/authz-ir`](../../authz-ir/README.md))
