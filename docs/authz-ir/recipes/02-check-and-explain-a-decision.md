# Check and explain a decision against the IR

`IREvaluator` answers a permission check from a `PolicyIR` and a set of tuples, with no database and no booted domain, and returns a tree of every step it took. Use it to try a policy before you wire it up, to pin down what a compiled policy grants in a unit test, and to answer "who can see this invoice?".

## When to use

- You design a relation model and want to see what it grants before writing config.
- A test must state what the compiled `authz.ir.json` allows, without a database.
- You need the list of objects a user reaches, or the users who reach an object, under the IR's rules.

## What you need

- Packages: `@spinajs/authz-ir`
- A `PolicyIR`: written by hand as below, or read from `authz.ir.json` ([Compile your app's policy and inspect it](01-compile-and-inspect-your-policy.md)).

## Steps

1. Write the policy. Here a project has managers and viewers (users or whole teams); an invoice points at its project through the `project_id` column; anyone who views the project reads its invoices, and a manager approves invoices up to 10 000.
2. Run `validateIR` on it. An empty list means every name it uses exists.
3. Load the data into a `MemoryTupleSource`: stored tuples with `add`, column values with `setColumn`.
4. Ask `check`, and print the tree when the answer surprises you.
5. List with `listObjects` and `listSubjects`.

```ts sample
import assert from 'node:assert/strict';
import { IREvaluator, MemoryTupleSource, validateIR } from '@spinajs/authz-ir';
import type { ExplainNode, PolicyIR } from '@spinajs/authz-ir';

const rebac = { kind: 'tuples', store: 'authz_rebac_tuple' } as const;

export const invoicePolicy: PolicyIR = {
  version: 1,
  types: {
    user: { relations: {}, permissions: {} },
    team: { relations: { member: { allowed: ['user', 'team#member'], source: rebac } }, permissions: {} },
    project: {
      relations: {
        manager: { allowed: ['user'], source: rebac },
        viewer: { allowed: ['user', 'team#member'], source: rebac },
      },
      permissions: { view: { union: [{ computed: 'viewer' }, { computed: 'manager' }] } },
    },
    invoice: {
      relations: { parent: { allowed: ['project'], source: { kind: 'column', model: 'Invoice', column: 'project_id' } } },
      permissions: {
        view: { tupleToUserset: { tupleset: 'parent', computed: 'view' } },
        approve: { caveat: 'under_limit', of: { tupleToUserset: { tupleset: 'parent', computed: 'manager' } } },
      },
    },
  },
  permissions: {
    'invoice:read': { type: 'invoice', relation: 'view', list: true, source: { origin: 'recipe' } },
    'invoice:approve': { type: 'invoice', relation: 'approve', list: false, source: { origin: 'recipe' } },
  },
  caveats: { under_limit: { params: { 'resource.amount': 'double' }, expr: { attr: 'resource.amount', lte: 10000 } } },
  combine: { default: { algorithm: 'deny-overrides' } },
  principal: { ceiling: true, delegation: true, ancestry: 'parent', roles: {} },
  opaque: [],
};

export function printTree(node: ExplainNode, depth = 0): string[] {
  return [`${'  '.repeat(depth)}${node.truth} ${node.label} [${node.source}]`, ...node.children.flatMap((c) => printTree(c, depth + 1))];
}

export async function invoiceAccess(): Promise<void> {
  assert.deepEqual(validateIR(invoicePolicy), []);

  const alice = { type: 'user', id: 'alice' };
  const bob = { type: 'user', id: 'bob' };
  const i1 = { type: 'invoice', id: 'i1' };
  const tuples = new MemoryTupleSource(invoicePolicy)
    .add({ type: 'project', id: 'p1' }, 'manager', alice)
    .add({ type: 'team', id: 'finance' }, 'member', bob)
    .add({ type: 'project', id: 'p1' }, 'viewer', { type: 'team', id: 'finance', relation: 'member' })
    .setColumn('Invoice', 'project_id', i1, { type: 'project', id: 'p1' })
    .setColumn('Invoice', 'project_id', { type: 'invoice', id: 'i2' }, { type: 'project', id: 'p1' });
  const evaluator = new IREvaluator(invoicePolicy, tuples);

  const read = await evaluator.check({ principal: bob, permission: 'invoice:read', resource: i1 });
  assert.equal(read.truth, 'allow');
  console.log(printTree(read.tree).join('\n'));

  // The caveat reads resource.amount: without it the answer is unknown, not deny.
  const blind = await evaluator.check({ principal: alice, permission: 'invoice:approve', resource: i1 });
  assert.equal(blind.truth, 'unknown');
  const small = await evaluator.check({ principal: alice, permission: 'invoice:approve', resource: i1, context: { resource: { amount: 2500 } } });
  const large = await evaluator.check({ principal: alice, permission: 'invoice:approve', resource: i1, context: { resource: { amount: 25000 } } });
  assert.deepEqual([small.truth, large.truth], ['allow', 'deny']);

  const readable = [];
  for await (const o of evaluator.listObjects({ principal: bob, permission: 'invoice:read', type: 'invoice' })) readable.push(o.id);
  assert.deepEqual(readable, ['i1', 'i2']);

  const readers = [];
  for await (const s of evaluator.listSubjects(i1, 'invoice:read', 'user')) readers.push(s.id);
  assert.deepEqual(readers, ['alice', 'bob']);
}
```

Bob's `invoice:read` tree shows the whole path, from the column to the team membership:

```
allow user:bob invoice:read invoice:i1 [permissions.invoice:read]
  allow invoice:i1#view [types.invoice.permissions.view]
    allow parent->view [tupleToUserset]
      allow invoice:i1#parent@project:p1 [tuple]
        allow project:p1#view [types.project.permissions.view]
          allow union [union]
            allow project:p1#viewer [types.project.relations.viewer]
              allow union [union]
                allow project:p1#viewer@team:finance#member [tuple]
                  allow team:finance#member [types.team.relations.member]
                    allow union [union]
                      allow team:finance#member@user:bob [tuple]
                        allow team:finance#member@user:bob [tuples]
```

## How it works

- `check` computes `allowed(p, perm, r) = perm(p, r) ∧ ceiling(p, perm, r) ∧ delegation(p, perm, r)`: the permission's binding names the relation to evaluate on the resource, and the principal's ceiling and `onBehalfOf` narrow the result ([The reference evaluator](../03-reference-evaluator.md)).
- Answers are three-valued: `'allow'`, `'deny'` or `'unknown'`, combined in Kleene logic. `unknown` comes from an opaque rewrite, an unknown caveat, a caveat whose context lacks an attribute it reads, a condition that throws, or a check past `maxDepth` hops or `maxCalls` node evaluations.
- Every node of `tree` has a `label`, a `truth` and a `source`: the IR path of a rewrite (`types.invoice.permissions.view`) or the data it read (`tuple`, `tuples`). The tree of a denial shows which branch failed.
- `MemoryTupleSource` serves `tuples` and `ancestor` relations from `add` and column relations from `setColumn`. Given the IR in its constructor, it also answers reverse lookups on columns, which `listObjects` needs.
- It is the reference the real engine, decision replay and the verifier are compared with, not the engine an app runs.

## Variations

- **Test the compiled policy.** Read `authz.ir.json` with `parsePolicyIR(text)` and add tuples under the names the compilers use: an RBAC role is the relation `role__<role>`, held on its scope object or on `$global:$global` (`GLOBAL_OBJECT`) when it has no scope ([Compiling models](../02-compiling-models.md#what-each-model-compiles-to)).
- **A token with a ceiling.** `principal: { type: 'user', id: 'alice', ceiling: { permissions: ['invoice:read'] } }` denies `invoice:approve` with the step `invoice:approve is outside the ceiling`. `ceiling.resources` walks the `principal.ancestry` relation (`parent`), so `[{ type: 'project', id: 'p1' }]` covers `invoice:i1`.
- **An agent acting for a user.** `principal: { type: 'agent', id: 'bot', onBehalfOf: bob }` needs both the agent and Bob to hold the permission (the default `delegation: 'intersect'`); with `delegation: 'inherit'` Bob's access is enough.
- **One level of the rewrite.** `await evaluator.expand({ type: 'project', id: 'p1' }, 'view')` returns the `UsersetTree` of `project:p1#view` (Zanzibar Expand), naming computed usersets instead of following them.
- **Limits.** `new IREvaluator(ir, tuples, { maxDepth: 8, maxCalls: 10000 })` are the defaults; past them a check answers `unknown`. The lists throw `IRLimitExceeded` past `maxCalls`, and leave out what lies past `maxDepth`. `functions` gives the condition functions caveats may call.
- **Your own data source.** Implement `TupleSource` (`read`, `reverse`, `column`) to evaluate against real tables.

## Pitfalls

- **`unknown` is not `deny`.** A caveat that reads `resource.*` needs the row's attributes in `context`; the evaluator never loads a row. Assert the exact truth value in tests.
- **The resource needs an id.** `check` throws `TypeError` for a resource without one, except `$global`.
- **A permission on another type denies.** `invoice:read` checked on a `project` answers `deny` with `invoice:read applies to invoice, not project`, not an error.
- **A typo denies quietly.** A rewrite that names a missing relation evaluates to `deny` with a `no such relation` node. Run `validateIR` first: it reports the same typo as `IR001`.

## See also

- [The reference evaluator](../03-reference-evaluator.md)
- [The IR](../01-the-ir.md#rewrites)
- [Find out why a check denied](../../authz/recipes/05-find-out-why-a-check-denied.md): the engine's own explain
- [`@spinajs/authz-verify`](../../authz-verify/README.md): prove a property for every data set instead of checking one
