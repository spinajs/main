---
"@spinajs/orm": major
---

Model lifecycle hooks. `ModelHook` is a port: register a subclass app-wide with `@Injectable(ModelHook)` (it runs for every model its `appliesTo(model)` accepts) or attach it to a model and its subclasses with `@ModelHooks(Hook)`; or decorate a model method with `@BeforeInsert()`, `@AfterInsert()`, `@BeforeUpdate()`, `@AfterUpdate()`, `@BeforeDelete()`, `@AfterDelete()` or `@AfterLoad()`. Hooks run by `order`, one after another, with a `ModelRowContext` (`event`, `operation`, `source`, `model`, `instance`, `driver`, `behaviour`). Instance `insert()`, `update()`, `archive()` and `destroy()` fire them; a before-insert hook runs before the key checks and the NOT NULL check of the conversion. A hook that answers `transactional()` gets one transaction around the write when none is open and never opens a savepoint inside one. A model without hooks runs exactly the statements it ran before.

Major: `ModelMiddleware`, which nothing ever called, is removed. An application that subclassed it replaces the class with a `ModelHook`; the model is `ctx.instance`:

```ts
// before: never called
@Injectable(ModelMiddleware)
class Stamp extends ModelMiddleware {
  async onInsert(model: ModelBase) { Reflect.set(model, 'Slug', slugOf(model)); }
  async onUpdate() {}
  async onDelete() {}
  async onSelect() {}
}

// after: runs before every instance insert, ahead of the conversion
@Injectable(ModelHook)
class Stamp extends ModelHook {
  public appliesTo(model: Class<ModelBase>) { return model === Article; }
  public beforeInsert(ctx: ModelRowContext) { Reflect.set(ctx.instance, 'Slug', slugOf(ctx.instance)); }
}
```

See the 4.0 upgrade notes.
