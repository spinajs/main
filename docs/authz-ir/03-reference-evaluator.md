# The reference evaluator

`IREvaluator` answers a check from a `PolicyIR` and a `TupleSource`. It is small and direct on purpose: it is the reference the real engine, decision replay and the verifier are compared with, never the engine an app runs.

```ts
import { IREvaluator, MemoryTupleSource } from '@spinajs/authz-ir';

const tuples = new MemoryTupleSource(ir)
  .add({ type: 'org', id: 'o1' }, 'role__accountant', { type: 'user', id: 'u1' })
  .setColumn('Invoice', 'project_id', { type: 'invoice', id: 'i1' }, { type: 'project', id: 'p1' });

const evaluator = new IREvaluator(ir, tuples, { maxDepth: 8 });
const { truth, tree } = await evaluator.check({ principal: { type: 'user', id: 'u1' }, permission: 'invoice:read', resource: { type: 'invoice', id: 'i1' }, context: { resource: { status: 'open' } } });
```

## Methods

| Method | Answers |
| --- | --- |
| `check(input)` | `{ truth, tree }` for `allowed(p, perm, r) = perm(p, r) ∧ ceiling(p, perm, r) ∧ delegation(p, perm, r)`. `input` holds the `principal` (type, id, attributes, companions, ceiling, `onBehalfOf`, delegation), the `actor` when it is not the principal, the `permission`, the `resource` (the id may be left out on `$global`), the caveat `context` and the instant `at` (default now). |
| `expand(object, relation)` | One level of the userset rewrite of `object#relation` (Zanzibar Expand), as a `UsersetTree`. Throws `TypeError` for an unknown relation. |
| `listObjects({ principal, permission, type, ... })` | The objects of `type` the check allows, sorted, as an async iterable. |
| `listSubjects(object, permission, subjectType)` | The subjects of `subjectType` the check allows on `object`, the wildcard included, sorted. It takes no `context`, so a subject whose access needs a caveat value is left out. |

Both lists hold only what `check` answers `allow` for; an `unknown` is left out without a sign. They throw `IRLimitExceeded` when finding the candidates takes more than `maxCalls` reads. `listObjects` does not find an object that only a `self` relation grants.

## Three-valued answers

`truth` is `'allow'`, `'deny'` or `'unknown'`, combined in Kleene logic (`and3`, `or3`, `not3`): the same three values as ReBAC's `member`, `not` and `unknown` and a residual's TRUE, FALSE and UNKNOWN. `unknown` is the answer through an opaque rewrite, an unknown caveat, a caveat whose context lacks an attribute it reads, a condition that throws, a hop or an `onBehalfOf` chain past `maxDepth`, a check that needs more than `maxCalls` node evaluations, and a relation the `TupleSource` can read only in part.

`tree` is an `ExplainNode`: `{ label, truth, children, source }`, one node per step, with `source` locating the step in the IR or the data. On a caveat node `tupleContext` lists the paths a conditional tuple's context set.

## Caveats

A caveat compiles its `Condition` with the core condition compiler and evaluates it against the request. A conditional tuple's own context, keyed by parameter path, wins over the request context; it cannot set `env.now` or `actor.*`. The instant is always the evaluation's, and a tuple's caveat reads the principal as the actor. `IREvaluatorOptions.functions` gives the condition functions caveats may call (default the core built-ins).

## Limits

| Option | Default | Meaning |
| --- | --- | --- |
| `maxDepth` | `8` | Tuple hops from the requested object, as ReBAC, and `onBehalfOf` hops; past it the answer is `unknown`. |
| `maxCalls` | `10000` | Node evaluations per check, as ReBAC; past it the answer is `unknown`. |

## `MemoryTupleSource`

A `TupleSource` in memory, for tests and verifier witnesses. `add(object, relation, subject)` and `remove(...)` hold tuples of `tuples`, `ancestor` and `resolver` relations; `setColumn(model, column, object, target)` holds column relations (`undefined` clears the column, a NULL foreign key). Given the IR, it also answers reverse lookups on column relations. A tuple added again with another caveat keeps the first caveat; `remove` it first.

A `TupleSource` of your own implements three methods:

| Method | Returns |
| --- | --- |
| `read(object, relation)` | The subjects of the relation on the object, as an async iterable. |
| `reverse(subject, relation, objectType)` | The objects of the type on which the subject holds the relation. `listObjects` needs it. |
| `column(model, column, object)` | The object the column of the row names, or `undefined` for NULL. |

For a relation it cannot read, or can read only in part, it throws `TupleSourceGap(known, gaps)`: the check then answers `unknown` unless the known subjects decide it. `expand` and the lists do not catch the gap.

## Where it is the oracle

- `irAgreement` of `@spinajs/authz-testing` checks that the engine and the evaluator agree on generated policies and data.
- Decision replay evaluates a logged decision again with the evaluator, on the policy and data as they were ([Decision replay](../authz-orm/10-decision-replay.md)).
- The verifier re-runs every counterexample through the evaluator before it reports it ([Engines and verdicts](../authz-verify/02-engines-and-verdicts.md)).

## Related

- [The IR](01-the-ir.md).
- [`@spinajs/authz-testing`](../authz-testing/README.md).
