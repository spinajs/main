# Tuple administration

Importing `@spinajs/authz-rebac` plugs tuples into `AuthzAdmin`: the commands `tuple.write` and `tuple.delete`, the queries `tuples`, `tuples.expand` and `tuples.subjects`, and the tuple part of `scope.forget`. The batch pipeline (validation, permission, guard, transaction, change publication) is the core's: see [AuthzAdmin](../authz/10-authz-admin.md).

## How it works

### The writable store

Commands and queries work on the domain's one `MemoryTupleStore` or `DbTupleStore` registered as `TupleStore`. Register the instance the `RebacModel` reads. None registered: `AuthzConfigError` (`scope.forget` then has nothing to forget); two: `AuthzConfigError`.

### `tuple.write` and `tuple.delete`

```ts
{ kind: 'tuple.write', tuple: { object: { type: 'doc', id: 'd1' }, relation: 'viewer', subject: { object: { type: 'group', id: 'eng' }, relation: 'member' } } }
{ kind: 'tuple.delete', tuple: { object: { type: 'doc', id: 'd1' }, relation: 'viewer', subject: { type: 'user', id: 'dave' } } }
```

1. **Validate**: the tuple's shape (`invalid_command`, field `tuple`, or `tuple.caveat` / `tuple.caveat.context` for a malformed caveat). For a write, every `RebacModel` of the domain must admit it: `unknown_relation` (field `tuple.object` or `tuple.relation`), `subject_not_allowed` (field `tuple.subject`) or `invalid_caveat_context` (field `tuple.caveat.context`); for a `DbTupleStore` the values must fit the columns (`invalid_command` with the field).
2. **Permission**: `authz:tuples.manage` on the tuple's object (mappable in `authz.admin.permissions`).
3. **Apply**: the write joins the batch transaction; a memory write undoes itself on rollback.
4. **Result**: `affected: 1`, the tags `rebac`, `rebac:<namespace>`, `model:<name>` of every `RebacModel`, and the event `TupleChanged { object, relation, subject, op, caveat? }` built from the stored tuple. Writing a stored tuple or deleting a missing one is `affected: 0`, without tags or event.

### Conditional tuples

A tuple may carry `caveat: { name, context? }` ([Conditional tuples](06-conditional-tuples.md)). Writing a stored tuple with another caveat fails with `caveat_conflict` (field `tuple.caveat`) and rolls the batch back; to change a caveat, delete and write in one batch. A delete matches by key: it may omit the caveat, and its `TupleChanged` carries the stored one.

The `tuples.subjects` query takes an optional `env`. With it, caveats are evaluated and holders whose caveat stays undecided come back as `{ type, id, conditional: true }`; without it, every conditional holder does.

### The `tuples` query

```ts
await admin.list(actor, { kind: 'tuples', scope: { type: 'doc', id: 'd1' }, relation: 'viewer', page: { limit: 50, offset: 0 } });
```

`scope` is the object, or a namespace (`{ type: 'doc' }`); `relation` and `subject` narrow further. `AuthzAdmin` checks `authz:tuples.read` at the scope, `$global` without one. Pages go by offset.

### The `tuples.expand` and `tuples.subjects` queries

```ts
const scope = { type: 'doc', id: 'd1' };
await admin.list(actor, { kind: 'tuples.expand', scope, relation: 'view' });
await admin.list(actor, { kind: 'tuples.subjects', scope, relation: 'view', subjectType: 'user', env: { ip: '10.0.0.1' } });
```

| Query | Answer | Permission at the scope |
| --- | --- | --- |
| `tuples.expand` | One item: the userset tree of `RebacModel.expand()`. | `authz:tuples.expand.read` |
| `tuples.subjects` | The holders of `subjectType`, as `RebacModel.listSubjects()` finds them. | `authz:tuples.subjects.read` |

- `scope` is one object, and `relation` is a relation or a permission of its namespace. `env` is optional.
- A malformed field fails with `invalid_query`. A name no `RebacModel` of the domain knows fails with `not_found`.
- `tuples.subjects` fails with `limit_exceeded` when `maxDepth` cuts the walk. Past `maxCalls` both queries throw `RebacLimitExceeded`.
- Neither query pages. A `tuples.expand` tree marks what `maxDepth` or a cycle cut off with a `truncated` node.

See [See who has access and why](recipes/05-see-who-has-access-and-why.md).

### `scope.forget`

Removes the tuples whose object is the forgotten node, and every tuple whose subject is the node or one of its subject sets (`folder:9#viewer@contract:4201#member`, `folder:9#parent@contract:4201`), wherever it is held, so an object that later reuses the id inherits nothing. A tuple written naming the node while or after it is forgotten is kept: ReBAC keeps no record of deleted nodes. Each removed tuple is counted once in `affected` and emits one `TupleChanged` with `op: 'delete'`; its `object` and `subject` tell which side of the node it was on. The change tags every namespace a removed tuple lived in.

Only a `MemoryTupleStore` or a `DbTupleStore` (or a subclass of one) is forgotten in: with a `TupleStore` of your own, `scope.forget` removes no tuple, on either side. Remove them from your store yourself when a node is deleted.

### HTTP

`import '@spinajs/authz-rebac/http'` registers `RebacCommandSchemas`, so `POST /authz/commands` of `@spinajs/authz-http-admin` accepts and documents both commands, `caveat` included. The schema is stricter than the store: a caveat context holds at most 64 keys, strings of 1024 characters and lists of 256 items. `@spinajs/authz-http-admin` is an optional peer dependency.

## See also

- [Tuple stores](03-tuple-stores.md)
- [Namespaces](02-namespaces.md#tuples-that-fit)
