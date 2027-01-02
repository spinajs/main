# See who has access to an object and why

The "Share" dialog of a document lists everyone who can open it, including people who get access through a group or a parent folder, and support needs to see the path that grants it. `RebacModel.listSubjects()` answers "who", `RebacModel.expand()` returns the tree of tuples behind it, and `AuthzAdmin` serves both as admin queries.

## When to use

- A share dialog or an access review shows who can open, edit or share an object.
- Support must explain why someone can (or cannot) see a document.
- Before deleting a group or moving a folder, you want to know who loses access.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-rebac`
- The model and namespaces of [Inherit access from a parent folder](02-inherit-access-from-a-parent-folder.md).

## Steps

1. Ask the model directly when you hold it (a script, a test, a service of your own). `listSubjects(object, name, subjectType)` follows subject sets, arrows and the set operators and returns the subjects of one type. `expand(object, name)` returns the userset tree, Zanzibar's expand.

```ts sample
import { fakeModelInitContext } from '@spinajs/authz-testing';
import { MemoryTupleStore, RebacModel, objectKey, subjectKey } from '@spinajs/authz-rebac';
import type { NamespaceDef, Tuple, UsersetTree } from '@spinajs/authz-rebac';

const item: NamespaceDef = {
  relations: { parent: ['folder'], owner: ['user'], editor: ['user', 'group#member'], viewer: ['user', 'group#member'] },
  permissions: {
    share: { union: ['owner', 'parent->share'] },
    edit: { union: ['owner', 'editor', 'parent->edit'] },
    view: { union: ['edit', 'viewer', 'parent->view'] },
  },
};

const t = (type: string, id: string, relation: string, subject: Tuple['subject']): Tuple => ({ object: { type, id }, relation, subject });

export function describe(tree: UsersetTree, indent = ''): string[] {
  const deeper = indent + '  ';
  switch (tree.kind) {
    case 'tuples': {
      const held = [...tree.subjects.map(subjectKey), ...(tree.conditional ?? []).map((c) => `${subjectKey(c.subject)} (if ${c.caveat.name})`)];
      return [`${indent}${objectKey(tree.object)}#${tree.relation}: ${held.join(', ') || '-'}`];
    }
    case 'computed':
      return describe(tree.child, indent);
    case 'tupleToUserset':
      return [`${indent}${objectKey(tree.object)}#${tree.tupleset} -> ${tree.computed}`, ...tree.children.flatMap((c) => describe(c, deeper))];
    case 'union':
    case 'intersection':
      return [`${indent}${tree.kind}`, ...tree.children.flatMap((c) => describe(c, deeper))];
    case 'exclusion':
      return [`${indent}exclusion`, ...describe(tree.base, deeper), `${indent}minus`, ...describe(tree.subtract, deeper)];
    case 'caveat':
      return [`${indent}if ${tree.caveat.name}`, ...describe(tree.child, deeper)];
    case 'truncated':
      return [`${indent}${objectKey(tree.object)}#${tree.relation}: cut (cycle or maxDepth)`];
  }
}

export async function whoCanRead(): Promise<{ users: string[]; complete: boolean; why: string[] }> {
  const store = new MemoryTupleStore([
    t('folder', 'sales', 'parent', { type: 'folder', id: 'company' }),
    t('doc', 'forecast', 'parent', { type: 'folder', id: 'sales' }),
    t('folder', 'company', 'viewer', { object: { type: 'group', id: 'staff' }, relation: 'member' }),
    t('folder', 'sales', 'editor', { type: 'user', id: 'maria' }),
    t('doc', 'forecast', 'owner', { type: 'user', id: 'olga' }),
    t('group', 'staff', 'member', { type: 'user', id: 'tom' }),
  ]);
  const model = new RebacModel({ store, namespaces: { group: { relations: { member: ['user'] } }, folder: item, doc: item }, permissions: { 'doc:read': 'doc#view' } });
  await model.init(fakeModelInitContext({ model: 'rebac', permissions: [{ name: 'doc:read', types: ['doc'] }] }));

  const forecast = { type: 'doc', id: 'forecast' };
  const list = await model.listSubjects(forecast, 'view', 'user');
  return {
    users: list.subjects.map((s) => s.id), // ['maria', 'olga', 'tom']
    complete: list.complete,
    why: describe(await model.expand(forecast, 'view')),
  };
}
```

`why` reads:

```text
union
  union
    doc:forecast#owner: user:olga
    doc:forecast#editor: -
    doc:forecast#parent -> edit
      union
        folder:sales#owner: -
        folder:sales#editor: user:maria
        folder:sales#parent -> edit
          union
            folder:company#owner: -
            folder:company#editor: -
            folder:company#parent -> edit
  doc:forecast#viewer: -
  doc:forecast#parent -> view
    union
      union
        folder:sales#owner: -
        folder:sales#editor: user:maria
        folder:sales#parent -> edit
          union
            folder:company#owner: -
            folder:company#editor: -
            folder:company#parent -> edit
      folder:sales#viewer: -
      folder:sales#parent -> view
        union
          union
            folder:company#owner: -
            folder:company#editor: -
            folder:company#parent -> edit
          folder:company#viewer: group:staff#member
          folder:company#parent -> view
```

A leaf lists a subject set (`group:staff#member`) without opening it: expand that set in turn (`model.expand({ type: 'group', id: 'staff' }, 'member')`) to see its members.

2. Serve the same answers to an admin screen through `AuthzAdmin`. The `tuples.subjects` and `tuples.expand` queries need `authz:tuples.subjects.read` and `authz:tuples.expand.read` on the object; map them to a permission your users hold, for example the right to share:

```ts
// config/authz.ts
export default {
  authz: {
    admin: {
      permissions: {
        'tuple.*': { doc: 'doc:share' },
        'list.tuples.subjects': { doc: 'doc:share' },
        'list.tuples.expand': { doc: 'doc:share' },
      },
    },
  },
};
```

```ts sample
import { authz } from '@spinajs/authz';
import type { UsersetTree } from '@spinajs/authz-rebac';
import '@spinajs/authz-rebac';

export interface Holder {
  readonly type: string;
  readonly id: string;
  readonly conditional?: true;
}

export async function shareDialog(docId: string): Promise<{ readers: Holder[]; editors: Holder[] }> {
  const doc = { type: 'doc', id: docId };
  const holders = async (relation: string) => (await authz().admin().list(authz().current(), { kind: 'tuples.subjects', scope: doc, relation, subjectType: 'user' })).items as Holder[];
  return { readers: await holders('view'), editors: await holders('edit') };
}

export async function accessTree(docId: string): Promise<UsersetTree> {
  const { items } = await authz().admin().list(authz().current(), { kind: 'tuples.expand', scope: { type: 'doc', id: docId }, relation: 'view' });
  return items[0] as UsersetTree;
}
```

## How it works

- Both walk the namespaces from the object down, reading each `object#relation` once per call, under the model's `maxDepth` and `maxCalls` (`RebacLimitExceeded` past `maxCalls`).
- `listSubjects` combines the holders with the set operators: union adds, intersection keeps those in every branch, exclusion removes. `complete: false` means `maxDepth` cut the walk: some holders may be missing, and under an `exclusion` a listed holder may be one the check refuses. The `tuples.subjects` query refuses such an answer with `limit_exceeded` rather than show a short list.
- `expand` does not evaluate caveats: a leaf lists conditional subjects apart (`conditional`), and an arrow through a conditional tuple is wrapped in a `caveat` node. `listSubjects` evaluates them when you pass `{ env }`, and returns holders under an undecided caveat in `conditional`.
- The admin queries resolve the first `RebacModel` of the domain whose namespaces know `object#relation`, else fail with `not_found`.

## Variations

- **Why was one person allowed or denied?** `authz().explain({ principal, permission, resource })` shows which models voted and how; the ReBAC vote carries `no_access`, `caveat_unknown` or a `maxDepth` error ([Find out why a check denied](../../authz/recipes/05-find-out-why-a-check-denied.md)). Use `expand` to see through which tuples.
- **One relation only.** `listSubjects(doc, 'viewer', 'user')` asks a relation instead of a permission: only `viewer` tuples, opened through subject sets.
- **The raw tuples.** The `tuples` admin query pages through the stored tuples of an object or a namespace, narrowed by relation and subject ([Tuple administration](../05-tuple-administration.md#the-tuples-query)).
- **The whole model as data.** `RebacModel.toIR()` puts the namespaces into the policy IR, which `@spinajs/authz-ir` can export to OpenFGA or check with its reference evaluator ([Compiling models](../../authz-ir/02-compiling-models.md)).

## Pitfalls

- **These are reads for people, not checks.** Decide access with `authz().check()`: it also runs the other models, ceilings and caveats against the real request.
- **Wide objects make large answers.** An object shared with a big group lists every member. Page or summarise in the UI, and ask for a relation instead of a permission where that is enough.
- **A cut tree is not "no access".** A `truncated` node marks a cycle or the `maxDepth` limit; what lies below it is unknown.

## See also

- [Share documents with people and groups](01-share-documents-with-people-and-groups.md)
- [Model teams inside an organization](03-model-teams-inside-an-organization.md)
- [The ReBAC model](../01-rebac-model.md)
- [Tuple administration](../05-tuple-administration.md)
- [The reference evaluator](../../authz-ir/03-reference-evaluator.md) in authz-ir
