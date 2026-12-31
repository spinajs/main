---
"@spinajs/intl-orm": major
---

The translation state of a query is in its `Context`, where the ORM keeps it for every clone, instead of two properties of every select builder:

```ts
// before
query.AllowTranslate = false;
if (query.translated) { /* ... */ }

// after
query.Context.intl = { translate: false };
if (query.Context.intl?.translated) { /* ... */ }
```

`AllowTranslate` and `translated` no longer exist on `ISelectQueryBuilder`. TypeScript reports the old names; code that sets them through `any` or in JavaScript has to be found by hand, because the old property has no effect any more and the query is then translated. `IntlQueryExtension` has no `onClone()` now: a subclass that calls `super.onClone()` has to drop the call.
