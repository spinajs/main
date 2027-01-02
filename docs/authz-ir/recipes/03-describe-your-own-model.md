# Make your own model visible to analysis

A custom `AuthorizationModel` votes at runtime, but without `toIR` the policy IR holds nothing of it: the verifier answers `depends on opaque` for every permission it touches, and the policy hash cannot tell when its rules change. Give the model a `toIR(ctx)` that returns an `IRFragment`, and its rules join the compiled policy like RBAC's and ReBAC's.

## When to use

- You wrote a model ([Add a rule of your own with a model](../../authz/recipes/06-write-your-own-model.md)) and `authz:compile` lists it under `opaque`.
- `authz:verify` should prove assertions over permissions your model grants or denies.
- You want a test that pins down what the model grants, without booting a domain.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-ir` (the model imports only its types)
- A model class with a `name` and the rules you want to describe.

## Steps

Here a `support` model lets a ticket's assignee read and update it, and refuses updates to a closed ticket.

1. Describe the data the rule reads. The assignee is a column of the ticket row: a relation with `source: { kind: 'column', ... }`.
2. Describe the deny. "Closed" is a condition on the row: a caveat over `resource.status`, applied to "every principal" (`{ intersection: [] }`), the same shape ABAC policies compile to.
3. Bind each permission to the relation that permits it and, for updates, the one that denies it.
4. Merge the fragment, validate it and check it in a test.

```ts sample
import assert from 'node:assert/strict';
import { IREvaluator, MemoryTupleSource, mergeFragments, validateIR } from '@spinajs/authz-ir';
import type { IRFragment } from '@spinajs/authz-ir';

export function supportFragment(): IRFragment {
  return {
    // Must equal the model's `name`, or the merge lists the model as opaque.
    model: 'support',
    types: {
      ticket: {
        relations: { assignee: { allowed: ['user'], source: { kind: 'column', model: 'Ticket', column: 'assignee_id' } } },
        permissions: { support_closed: { caveat: 'ticket_closed', of: { intersection: [] } } },
      },
    },
    permissions: {
      'ticket:read': { type: 'ticket', permit: 'assignee', list: true, source: { origin: 'model:support' } },
      'ticket:update': { type: 'ticket', permit: 'assignee', deny: 'support_closed', source: { origin: 'model:support' } },
    },
    caveats: { ticket_closed: { params: { 'resource.status': 'string' }, expr: { attr: 'resource.status', eq: 'closed' } } },
  };
}

export async function supportFragmentTest(): Promise<void> {
  const { ir, conflicts } = mergeFragments([supportFragment()], { models: ['support'] });
  assert.deepEqual(conflicts, []);
  assert.deepEqual(validateIR(ir), []);
  assert.deepEqual(ir.opaque, []);

  const alice = { type: 'user', id: 'alice' };
  const t1 = { type: 'ticket', id: 't1' };
  const evaluator = new IREvaluator(ir, new MemoryTupleSource(ir).setColumn('Ticket', 'assignee_id', t1, alice));
  const update = async (status?: string) => (await evaluator.check({ principal: alice, permission: 'ticket:update', resource: t1, ...(status ? { context: { resource: { status } } } : {}) })).truth;

  assert.equal(await update('open'), 'allow');
  assert.equal(await update('closed'), 'deny');
  assert.equal(await update(), 'unknown');
  assert.equal((await evaluator.check({ principal: { type: 'user', id: 'bob' }, permission: 'ticket:read', resource: t1 })).truth, 'deny');
}
```

5. Return the fragment from the model. Import the IR types with `import type`, so the running app never loads `@spinajs/authz-ir`.

```ts
import { AuthorizationModel } from '@spinajs/authz';
import type { IRCompileContext } from '@spinajs/authz';
import type { IRFragment } from '@spinajs/authz-ir';

export class SupportModel extends AuthorizationModel {
  readonly name = 'support';
  // capabilities, init, applies, evaluate: see "Add a rule of your own with a model"

  toIR(_ctx: IRCompileContext): IRFragment {
    return supportFragment();
  }
}
```

After `npx spinajs authz:compile`, `authz.ir.json` binds `ticket:update` to `ticket#perm_ticket_update`, and the `opaque` line of the output no longer names `support`.

## How it works

- `compilePolicy` calls `toIR(ctx)` on every model of the domain that has it and merges the fragments with `mergeFragments` ([Compiling models](../02-compiling-models.md#merging)). A model whose `name` matches no fragment's `model` is listed in `opaque` as `{ kind: 'model', name }`.
- Each permission's `permit` and `deny` relations, from every model that binds it, are combined by the route `authz.combine` gives the type. Under `deny-overrides` the merged `ticket:update` is `exclusion(assignee, support_closed)` in the relation `perm_ticket_update`; `ticket:read`, with one permitting relation and no deny, binds `assignee` directly.
- The merge adds the `$global` type and gives every type without a `parent` relation the link `parent -> $global`.
- `ctx.config(path, default)` reads `authz.<model name>.<path>`, so a fragment can follow the model's config. `ctx.permissions` is the domain's permission registry; `ctx.stored` says whether policy held in database stores is compiled (`'include'`) or replaced by a `stored:<model>:<store>` placeholder (`'opaque'`).
- The fragment is a promise about `evaluate`: the IR must grant what the model grants. Check both sides on the same data in a test.

## Variations

- **A rule the IR cannot express.** The maintenance freeze of [Add a rule of your own with a model](../../authz/recipes/06-write-your-own-model.md) depends on a runtime switch, not on data. Describe its shape and mark the switch opaque: every answer through it is `unknown`, and the verifier says so, instead of the whole model being invisible.

```ts sample
import type { PermissionRegistry } from '@spinajs/authz';
import type { IRFragment, TypeDef } from '@spinajs/authz-ir';

export function maintenanceFragment(permissions: PermissionRegistry | undefined): IRFragment {
  const types: Record<string, TypeDef> = {};
  const bindings: NonNullable<IRFragment['permissions']> = {};
  for (const def of permissions?.all() ?? []) {
    if (def.action === 'read') continue;
    // `also` holds the other resource types of the permission; the deny relation must exist on each.
    const type = def.types[0] ?? def.resource;
    const also = def.types.slice(1);
    for (const t of [type, ...also]) types[t] ??= { relations: {}, permissions: { maintenance_frozen: { opaque: 'maintenance switch' } } };
    bindings[def.name] = { type, also, deny: 'maintenance_frozen', source: { origin: 'model:maintenance' } };
  }
  return { model: 'maintenance', types, permissions: bindings, opaque: [{ kind: 'rewrite', name: 'maintenance switch' }] };
}
```

Call it as `toIR(ctx) { return maintenanceFragment(ctx.permissions); }`.

- **Roles of your own.** `roles` maps a role name to the stored relations that hold it, so a principal's `ceiling.roles` can drop the others ([Principal narrowing](../02-compiling-models.md#principal-narrowing)).
- **Relations on every type.** `defaults` adds relations and permissions to every type but `$global` that no fragment defines under that name.

## Pitfalls

- **`model` must equal `name`.** A fragment named `'Support'` for a model named `'support'` still lists `{ kind: 'model', name: 'support' }` in `opaque`.
- **Names are shared across models.** The first fragment that defines `types.ticket.relations.assignee` wins; a different later definition is a merge conflict that `authz:compile` prints. Prefix relations your model owns (`support_closed`).
- **A permission of several types needs `also`.** A binding covers its `type` and the types in `also`, with the same `permit` and `deny` names on each. On any other type the IR holds nothing of your model.
- **Promise no more than `evaluate` does.** A fragment that grants more than the model makes the verifier prove things that are false at runtime.

## See also

- [Writing a model](../../authz/08-writing-a-model.md#policy-ir)
- [Compiling models](../02-compiling-models.md)
- [The IR](../01-the-ir.md)
- [Check and explain a decision against the IR](02-check-and-explain-a-decision.md)
