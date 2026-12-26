---
"@spinajs/orm": major
"@spinajs/orm-http": patch
"@spinajs/authz-orm": patch
---

A query statement class of your own no longer needs a `clone()`: `QueryStatement.clone()` copies every field; override it only when the statement reads its builder. `IsAggregate` is now a field of `QueryStatement`: in a statement class of your own, replace a getter `get IsAggregate() { return x; }` with `this.IsAggregate = x;` in the constructor. The protected field `_isAggregate` is gone; use `IsAggregate`. The keys read before an update or delete now group the conditions the same way the write itself does.
