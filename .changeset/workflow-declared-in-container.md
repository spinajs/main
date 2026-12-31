---
"@spinajs/workflow": minor
---

`@Workflow()` registers its class in the container, as `@Model()` does. `defineWorkflow()` and `undefineWorkflow()` are gone, and two workflow classes with the same class name are refused when the second one is declared, not when the registry resolves.

What to do, only if you called one of these functions from a 4.0 pre-release:

```ts
// before
defineWorkflow(OrderWorkflow, 'order', { version: 2 });
undefineWorkflow('order');

// now
const clean = DI.snapshot();
Workflow('order', { version: 2 })(OrderWorkflow);
await DI.restore(clean); // takes back every registration made after the snapshot
```
