# Test a relationship policy with a YAML table

Keep a relationship policy, its sample data and the answers you expect in one YAML file, in the OpenFGA test file format: a model, tuples, and `check` and `list_objects` assertions. `readScenario` reads the file, `runScenario` asks every question on the SpinaJS policy evaluator and returns each answer that differs.

## When to use

- You design a ReBAC policy ("team members see every task of a shared project, unless blocked") and want its rules pinned by examples before any code uses them.
- You import an OpenFGA model, or already have OpenFGA `.fga.yaml` tests, and want them to pass on SpinaJS.
- You want to test the compiled policy of your app (`authz.ir.json`) by permission name, without booting the app.

## What you need

- Packages: `@spinajs/authz-testing` (dev dependency), mocha and chai
- A model in the OpenFGA DSL (schema 1.1). `readOpenFga` of [`@spinajs/authz-ir`](../../authz-ir/04-openfga.md) reads it; the kit depends on that package.

## Steps

1. Write the scenario file next to the test. `tuples` at the top hold for every test; a test's own `tuples` are added to them for that test only. A subject is `type:id`, or `type:id#relation` for a set such as the members of a team.

```yaml
# test/projects.fga.yaml
name: project sharing
model: |
  model
    schema 1.1

  type user
  type team
    relations
      define member: [user]
  type project
    relations
      define owner: [user]
      define viewer: [user, team#member]
      define view: owner or viewer
  type task
    relations
      define project: [project]
      define assignee: [user]
      define blocked: [user]
      define read: (assignee or view from project) but not blocked
      define edit: assignee or owner from project
tuples:
  - { user: user:olga, relation: owner, object: project:apollo }
  - { user: team:qa#member, relation: viewer, object: project:apollo }
  - { user: user:quinn, relation: member, object: team:qa }
  - { user: project:apollo, relation: project, object: task:t1 }
  - { user: project:apollo, relation: project, object: task:t2 }
  - { user: user:sam, relation: assignee, object: task:t2 }
tests:
  - name: team members read every task of a shared project
    check:
      - { user: user:quinn, object: task:t1, assertions: { read: true, edit: false } }
      - { user: user:olga, object: task:t1, assertions: { read: true, edit: true } }
      - { user: user:sam, object: task:t1, assertions: { read: false } }
      - { user: user:sam, object: task:t2, assertions: { read: true, edit: true } }
    list_objects:
      - { user: user:quinn, type: task, assertions: { read: [task:t1, task:t2] } }
      - { user: user:sam, type: task, assertions: { read: [task:t2] } }
  - name: a block wins over the team grant
    tuples:
      - { user: user:quinn, relation: blocked, object: task:t1 }
    check:
      - { user: user:quinn, object: task:t1, assertions: { read: false } }
      - { user: user:quinn, object: task:t2, assertions: { read: true } }
```

2. Read the file in a test and run it. `runScenario` runs each scenario test on a fresh engine over its tuples; `irScenarioEngine` is the reference evaluator of the policy IR. The path is resolved from the directory mocha runs in.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { resolve } from 'node:path';
import { irScenarioEngine, readScenario, runScenario } from '@spinajs/authz-testing';

describe('project sharing policy', () => {
  it('answers every assertion of projects.fga.yaml', async () => {
    const scenario = await readScenario(resolve('test/projects.fga.yaml'));
    const failures = await runScenario(scenario, irScenarioEngine);
    expect(failures).to.deep.equal([]);
  });
});
```

3. Run it. A wrong expectation, for example `edit: true` for quinn on `task:t1`, fails the test, and `failures` names the scenario test, the assertion and the actual answer:

```ts
[
  {
    test: 'team members read every task of a shared project',
    assertion: { kind: 'check', user: { type: 'user', id: 'quinn' }, object: { type: 'task', id: 't1' }, relation: 'edit', expected: true },
    actual: 'deny',
  },
];
```

## How it works

- `readScenario(path)` parses the YAML, reads the model with `readOpenFga` into a `PolicyIR`, and turns every `check` and `list_objects` entry into a `ScenarioAssertion`. A file with `ir` or `ir_file` instead of `model` is a native scenario: its assertions name permissions, not relations (`scenario.asks` is `'permission'`).
- `runScenario(scenario, engineFor)` calls `engineFor(scenario, tuples)` once per test, asks every assertion of that test, then calls the engine's `dispose()`. It returns a `ScenarioFailure` (`test`, `assertion`, `actual`) for each answer that differs; an empty list means the table holds.
- `irScenarioEngine` loads the tuples into a `MemoryTupleSource` and answers with the `IREvaluator`. A check is `'allow'`, `'deny'` or `'unknown'`; only `'allow'` matches `true` and only `'deny'` matches `false`. `list_objects` results are compared sorted.
- The evaluator is the one the [`@spinajs/authz-ir` reference evaluator page](../../authz-ir/03-reference-evaluator.md) describes, so a table that passes here states what the policy means, independent of any database.

## Variations

- **Test the compiled policy of your app.** `spinajs authz:compile` of `@spinajs/authz-orm` writes `authz.ir.json` ([Policy versions](../../authz-orm/09-policy-versions.md#spinajs-authzcompile)). Point a `.authz.yaml` file at it with `ir_file` (resolved next to the YAML file) and assert permissions. RBAC roles compile to the relations `role__<role>`; a role held globally sits on `$global:$global`. A relation the model reads from a column (`@Owner`, `@Parent`) gets its value from `columns`, not from a tuple:

```yaml
# test/invoices.authz.yaml
name: invoice approval
ir_file: ../authz.ir.json
columns:
  - { object: invoice:i1, model: Invoice, column: project_id, value: project:p1 }
tuples:
  - { user: org:o1, relation: parent, object: project:p1 }
  - { user: user:ann, relation: role__accountant, object: org:o1 }
tests:
  - name: an accountant of the org approves its invoices
    check:
      - { user: user:ann, object: invoice:i1, assertions: { invoice:read: true, invoice:approve: true } }
      - { user: user:bob, object: invoice:i1, assertions: { invoice:read: false } }
```

- **One mocha test per scenario test.** In an ES module test file, read the scenario with top-level `await` and run each test alone:

```ts
const scenario = await readScenario(fileURLToPath(new URL('./projects.fga.yaml', import.meta.url)));

describe(scenario.name, () => {
  for (const test of scenario.tests) {
    it(test.name, async () => {
      expect(await runScenario({ ...scenario, tests: [test] }, irScenarioEngine)).to.deep.equal([]);
    });
  }
});
```

- **Conditional tuples.** A tuple may carry `condition: { name, context }`, and a check its own `context`. In a `.fga.yaml` file, the context keys are the OpenFGA parameter names (`env_ip`); the runner maps them to the IR paths (`env.ip`).
- **Another engine.** `engineFor` may return any `ScenarioEngine`: an object with `check(q)` returning `'allow' | 'deny' | 'unknown'`, and optional `listObjects(q)` and `dispose()`. Without `listObjects` the `list_objects` assertions are skipped.

```ts
import type { ScenarioEngine } from '@spinajs/authz-testing';

const engine: ScenarioEngine = {
  check: async (q) => ((await myChecker(q.user, q.relation, q.object)) ? 'allow' : 'deny'),
};
const failures = await runScenario(scenario, () => engine);
```

## Pitfalls

- **A `condition` needs its `# spina:caveat` comment.** `readOpenFga` does not read CEL: write `# spina:caveat <name> {...}` with the condition's IR form above each `condition` block, or the model is refused ([OpenFGA](../../authz-ir/04-openfga.md)).
- **A tuple on a relation the model lacks is refused.** `readScenario` throws `... is not a relation of the policy, so the tuple would never be read`: such a tuple can never make a `false` assertion fail, so it would test nothing.
- **A `.fga.yaml` context key must be a condition parameter.** An unknown key throws `<key> is no parameter of a condition`.

## See also

- [Fake models](../03-fake-models.md): `FakeTupleModel`, a ReBAC model to put behind the real engine
- [Reference residual evaluator](../12-filter-oracle.md)
- [OpenFGA](../../authz-ir/04-openfga.md) and [The IR](../../authz-ir/01-the-ir.md) in authz-ir
- [Test allow and deny cases against the real engine](01-test-allow-and-deny-cases.md)
