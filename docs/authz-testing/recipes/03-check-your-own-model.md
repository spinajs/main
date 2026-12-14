# Check your own model against the authorization contract

A model you write must keep promises the engine relies on: its capabilities are honest, its type-level residual (used for list queries) selects exactly the rows its concrete votes allow, and its answers change when its data does. `runModelConformance` turns those promises into mocha tests and probes them over a small world of principals and rows that you describe.

## When to use

- You wrote an `AuthorizationModel` ([Add a rule of your own with a model](../../authz/recipes/06-write-your-own-model.md)) and want proof it behaves before it guards real data.
- You put your own store behind an existing model (an `AssignmentStore` behind `RbacModel`, a `PolicyStore` behind `AbacModel`).
- A model works for single checks but list queries (`.accessible()`, `filter()`) return different rows.

## What you need

- Packages: `@spinajs/authz-testing` (dev dependency), `@spinajs/authz`, mocha
- The model class, and a few rows that exercise its rule.

## Steps

1. Write the model. This one permits the owner of a document (a row residual on the `owner` column) and denies suspended users outright. Suspending changes `version()`, so the engine drops cached decisions.
2. Write a `ModelFactory`. Each call returns a fresh model and its world: the principals who ask, the permissions asked about, the rows (`worldRows` reads them from a `FakeAdapter`) and the evaluation context options.
3. Add a mutation for each kind of data change: what it does (`apply`), a probe request whose answer it flips (`after` is the answer after the change), and the freshness the model promises (`version` here).
4. Call `runModelConformance(name, factory)` at the top level of a test file. It registers one `describe` with one `it` per check.

```ts sample
import 'mocha';
import { AuthorizationModel, FALSE, TRUE } from '@spinajs/authz';
import type { DecisionRequest, ModelCapabilities, PermissionDef, ResourceType, Vote } from '@spinajs/authz';
import { FakeAdapter, runModelConformance, userPrincipal, worldRows } from '@spinajs/authz-testing';
import type { ModelFactory } from '@spinajs/authz-testing';

const SUSPENDED = { code: 'suspended', priority: 100 };

export class DocOwnerModel extends AuthorizationModel {
  readonly name = 'doc-owner';
  readonly capabilities: ModelCapabilities = {
    effects: ['permit', 'deny'],
    residuals: ['true', 'false', 'cmp'],
    sync: 'always',
    fields: false,
    needsSubject: false,
    resourceTypes: ['doc'],
  };

  private readonly suspended = new Set<string>();

  suspend(userId: string): void {
    this.suspended.add(userId);
  }

  init(): void {}

  applies(permission: PermissionDef, type: ResourceType): boolean {
    return type === 'doc' && permission.resource === 'doc';
  }

  evaluate(req: DecisionRequest): Vote {
    if (this.suspended.has(req.principal.id)) {
      return { model: this.name, permitWhen: FALSE, denyWhen: TRUE, denies: [{ when: TRUE, reason: SUSPENDED }], cacheable: true };
    }
    return { model: this.name, permitWhen: { op: 'cmp', field: 'owner', cmp: 'eq', value: req.principal.id }, denyWhen: FALSE, cacheable: true };
  }

  version(): string {
    return [...this.suspended].sort().join(',');
  }
}

const factory: ModelFactory = () => {
  const docs = new FakeAdapter({
    types: ['doc'],
    rows: { doc: [{ id: 'd1', owner: 'alice' }, { id: 'd2', owner: 'bob' }, { id: 'd3', owner: null }] },
  });
  const model = new DocOwnerModel();
  return {
    model,
    world: {
      principals: ['alice', 'bob', 'carol'].map((id) => userPrincipal(id)),
      permissions: ['doc:read', 'doc:update'],
      rows: worldRows(docs),
      context: { adapters: [docs], permissions: ['doc:read', 'doc:update'] },
    },
    mutations: [
      {
        title: 'suspend alice',
        request: { principal: userPrincipal('alice'), permission: 'doc:update', resource: { type: 'doc', id: 'd1' }, subject: docs.all('doc')[0] },
        after: false,
        apply: () => model.suspend('alice'),
        freshness: 'version',
      },
    ],
  };
};

runModelConformance('DocOwnerModel', factory);
```

5. Run the file with mocha. A passing model prints the seven checks:

```text
DocOwnerModel
  ✔ capabilities are well-formed and applies keeps to resourceTypes
  ✔ init registers well-formed permissions, native filters and relations; every declared native op has a filter
  ✔ votes use only declared ops and effects, and honour fields, needsSubject and principalTypes
  ✔ the sync claim holds for type-level requests, and votes in a shared (preloaded) context are the fresh votes
  ✔ the type-level residual agrees with the concrete vote on every row, with and without a subject
  ✔ after a mutation the answers change as the model promises (live, version or invalidate), on the list side too
  ✔ votes are deterministic, and the deny reason does not depend on load order
```

## How it works

- Each check calls the factory for a fresh setup, runs `model.init` with a fake init context, and builds the routes: every world permission and type the model `applies` to.
- It then samples principal × route × row requests (concrete, with the row as subject, and type-level) and compares the answers. The `agreement` check evaluates the type-level residual on each row with the kit's [reference residual evaluator](../12-filter-oracle.md) and requires the concrete vote's answer.
- For each mutation the `invalidate` check asks the probe before and after `apply`, and requires every answer to equal a second setup where the change was applied before `init`.
- A failure is an `AssertionError` naming the request and both answers, and ends with `replay with { seed: N }`.

Every check and option is in [Model conformance](../06-model-conformance.md).

## Variations

- **Replay a failure** with the printed seed: `runModelConformance('DocOwnerModel', factory, { seed: 60308919 })`.
- **More or fewer probes**: `numRuns` (default `25`) and `samples` (default `12` requests per run).
- **Random worlds**: pass `seeds`, a fast-check arbitrary, and read `seed` in a `ModelFactory<Seed>`. The [`arb` namespace](../13-arbitraries.md) has generators for principals, permissions and tuples.
- **A model that holds no data** has nothing to mutate: pass `skip: ['invalidate']`.
- **One check at a time, or outside mocha**: `modelConformanceChecks(factory, opts)` returns the checks as objects with `id`, `title` and `run()`.
- **An adapter of your own** gets the same treatment from `runAdapterConformance` ([Adapter conformance](../07-adapter-conformance.md)).

## Pitfalls

- **Declare every residual op you return.** With `residuals: ['true', 'false']` the model above fails `votes` and `sync`: `permitWhen uses op 'cmp', which capabilities.residuals does not declare`.
- **A `version` mutation must change `version()`.** A constant version fails `invalidate` with `version() did not change`: the engine would keep serving cached decisions after the change.
- **Setups must not share data.** The determinism check holds two setups of one seed at once; build stores and rows inside the factory, not at module level.
- **`apply` must work before `init`.** The suite applies every mutation to a model that is not initialised yet, to compare against it.

## See also

- [Model conformance](../06-model-conformance.md)
- [Fake adapters, contexts and recorders](../04-fake-adapters-and-contexts.md)
- [Add a rule of your own with a model](../../authz/recipes/06-write-your-own-model.md) in authz
- [Writing a model](../../authz/08-writing-a-model.md) in authz
