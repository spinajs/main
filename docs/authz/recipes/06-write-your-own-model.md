# Add a rule of your own with a model

RBAC and ABAC cover most rules, but some fit neither: "nobody writes during a maintenance window", "a tenant past its billing date is read-only". Write an `AuthorizationModel`: a class that votes on checks. The engine combines its vote with the other models, so your rule can deny on top of roles and policies without touching them.

## When to use

- A rule depends on application state that is not a role, a policy or a row attribute.
- The rule must apply to every permission, or to a whole group of them, at once.
- You want the rule switched at run time, with cached decisions dropped when it changes.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/di`
- The model registered before the domain boots, and listed in `authz.models`.

## Steps

1. Extend `AuthorizationModel`. Give it a unique `name` and honest `capabilities`: this model only denies, needs no row and answers synchronously.
2. Route it with `applies(permission, type)`: here every action except `read`.
3. Vote in `evaluate`: `permitWhen: FALSE` (it grants nothing) and `denyWhen: TRUE` with a reason while the freeze is on.
4. Return a `version()` that changes with the switch. A new version drops the domain's cached decisions and recomputes the routes.
5. Implement `listSupport`, `listPlan` and `summarize`, so `list: true` permissions and `covers()` keep working with the model routed.
6. Register it under `AuthorizationModel` and list its class name in `authz.models`.

```ts sample
import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { AuthorizationModel, FALSE, TRUE } from '@spinajs/authz';
import type { DecisionRequest, ListPlanRequest, ListSupport, ModelCapabilities, ModelListPlan, ModelSummary, PermissionDef, ResourceType, Vote } from '@spinajs/authz';

@Singleton()
export class MaintenanceSwitch {
  frozenUntil: Date | null = null;

  get frozen(): boolean {
    return this.frozenUntil !== null && this.frozenUntil.getTime() > Date.now();
  }
}

const FROZEN = { code: 'maintenance', priority: 100 };

@Singleton()
@Injectable(AuthorizationModel)
export class MaintenanceModel extends AuthorizationModel {
  readonly name = 'maintenance';
  readonly capabilities: ModelCapabilities = { effects: ['deny'], residuals: [], sync: 'always', fields: false, needsSubject: false };

  @Autoinject()
  protected Switch: MaintenanceSwitch;

  init(): void {}

  applies(permission: PermissionDef, _type: ResourceType): boolean {
    return permission.action !== 'read';
  }

  evaluate(_req: DecisionRequest): Vote {
    const until = this.Switch.frozen ? this.Switch.frozenUntil : null;
    if (!until) return { model: this.name, permitWhen: FALSE, denyWhen: FALSE, cacheable: true };
    return { model: this.name, permitWhen: FALSE, denyWhen: TRUE, denies: [{ when: TRUE, reason: FROZEN }], validUntil: until, cacheable: true };
  }

  version(): string {
    return this.Switch.frozen ? `frozen:${this.Switch.frozenUntil?.toISOString()}` : 'open';
  }

  listSupport(): ListSupport {
    return true;
  }

  async listPlan(_req: ListPlanRequest): Promise<ModelListPlan> {
    return this.Switch.frozen ? { kind: 'deny-all', reason: FROZEN } : { kind: 'abstain' };
  }

  async summarize(): Promise<ModelSummary> {
    return { model: this.name, permissions: [] };
  }
}
```

```ts
// config/authz.ts
export default {
  authz: {
    models: ['RbacModel', 'MaintenanceModel'],
    // Only needed when combine lists its models: it names them by their `name` property.
    combine: { default: { algorithm: 'deny-overrides', models: ['rbac', 'maintenance'] } },
  },
};
```

Freeze writes for an hour from an admin endpoint or a script:

```ts
(await DI.resolve(MaintenanceSwitch)).frozenUntil = new Date(Date.now() + 3600_000);
```

## How it works

- At boot the host resolves each name in `authz.models` in the domain's container, calls `init(ctx)` once, and asks `applies()` for every registered `(permission, type)` pair to build the route table.
- On a check, the routed models run `evaluate()`. Under `deny-overrides` (the default) any deny beats any permit, so a frozen system denies `maintenance` whatever roles the caller holds. The reason's `priority: 100` puts it ahead of `no_access` (400).
- Each top-level call reads every model's `version()`. A new value moves the engine's generation, clears the L2 cache and recompiles the routes, so toggling the switch takes effect on the next check without waiting for the cache TTL.
- `validUntil` caps how long a frozen decision may be cached; the version check covers an early unfreeze.
- `SYSTEM` is allowed before any model runs, so maintenance scripts under `runAs(SYSTEM, ...)` keep working during the freeze.
- A model that throws or times out is indeterminate: its vote becomes deny with `model_error`. Throw on failed data; never vote "no" for it, because a "no" is cached.

The whole contract, list plans and the vote fields: [Writing a model](../08-writing-a-model.md).

## Variations

- **Only some resource types**: `capabilities.resourceTypes: ['invoice', 'payment']`, or decide in `applies()`.
- **Only some principals**: `capabilities.principalTypes: ['user']` skips the model for services and agents.
- **A rule on the row**: return a residual such as `{ op: 'cmp', field: 'status', cmp: 'eq', value: 'locked' }` in `denyWhen`, list `'cmp'` in `capabilities.residuals`, and the engine evaluates it on the row the check passes as subject.
- **Read your own config** in `init(ctx)` with `ctx.config('freezeReads', false)`, which reads `authz.maintenance.freezeReads`.
- **One domain only**: list the model in `authz.domains.<name>.models` instead of `authz.models`; see [Domains](../05-domains.md#models-by-name).
- **A different combining rule**: a `Combinator` named in `authz.combine` ([Custom combining algorithm](../08-writing-a-model.md#custom-combining-algorithm)).

## Pitfalls

- **Registered is not active.** A model no `models` list names never runs; a model registered after its domain booted is never seen.
- **`combine` uses `name`, `models` uses the class name**: `'maintenance'` and `'MaintenanceModel'`. With `authz.combine.*.models` set, a model left out is not routed and boot only warns.
- **A vote must not depend on what the cache key lacks.** The key holds the principal's state, the permission, the resource and the models' versions, not `env` or `principal.identity`. Here the switch is in `version()`; otherwise set `cacheable: false`.
- **No `summarize`, no `covers()`.** Without it, `covers()` is false in every domain that routes the model.

## See also

- [Writing a model](../08-writing-a-model.md)
- [How a check works](../01-check-flow.md#combining-algorithms)
- [Domains](../05-domains.md)
- [Model conformance](../../authz-testing/06-model-conformance.md) in authz-testing
