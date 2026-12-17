# Lists and includes

A request may ask for relations to be loaded with the rows it reads. `@Includable` decides which relations a request may load; `@Include` hands the handler the checked relation names, and `@FromModel` honours the same list.

## How it works

1. `@Includable()` on a relation property adds it to `IModelDescriptor.IncludableRelations`.
2. `@Include(Model)` records a route parameter of type `'IncludeModelRouteArg'`. It reads `req.query[<argument name>]`, then the body's `<argument name>`, then `req.query[_<argument name>]`, and answers the relation names through `readInclude`, each checked against the model's `@Includable` relations. An absent value is `[]`.

## Decorators

| Decorator | Applies to | Arguments | Effect |
| --- | --- | --- | --- |
| `@Includable()` | Model relation property | none | A request may load the relation through `include`. |
| `@Include(Model)` | Route method parameter | a model class | The checked relation names of the request value named like the argument (`?include=` for an argument `include`), `[]` when absent. With a list of relations, `@Include(Model, relations)` is the typed form; see [Pagination and ordering](05-pagination-and-order.md#typed-sort-and-include). |

`readInclude(input, includable, options?)` accepts `"A,B"`, `'["A","B"]'` or a list of names. Repeats are dropped. A name outside `includable`, a value that is no text or list of text, or more than 16 names (`MAX_INCLUDES`) goes to `invalid` (default: `InvalidArgument`, `400`), and the message names the allowed relations.

`@FromModel` keeps its behaviour for a model with no `@Includable` relation: `?include=` populates any relation named. Once the model marks at least one relation `@Includable`, `@FromModel` populates only those and answers `400` for any other.

The names are compared exactly. `populate()` alone matches a relation name in any case and takes a nested path such as `Customer.Address`; once a model restricts its relations, `customer` and `Customer.Address` are refused with `400` like any other name outside the list.

## Related

- [Route arguments](02-route-args.md): `@FromModel` and its `include`.
