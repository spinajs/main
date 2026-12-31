# The 4.0 transforms

`V4_TRANSFORMS` holds five transforms. Two rewrite code, three only write a comment where a 4.0 change needs your decision.

| Transform | Changes | Leaves for you |
| --- | --- | --- |
| [`lib-mjs-imports`](#lib-mjs-imports) | Imports of `@spinajs/<pkg>/lib/mjs/...` | Deep paths the package root does not export, and `lib/cjs`: TODO and warning |
| [`esm-module-support`](#esm-module-support) | `DI.setESMModuleSupport()` and the `typeof module` switch | A switch inside a template string or a concatenation: warning only |
| [`problem-json-note`](#problem-json-note) | Nothing | TODO above every `@HandleException` |
| [`http-middleware-hooks`](#http-middleware-hooks) | Nothing | TODO above each middleware hook that was removed or changed |
| [`removed-names`](#removed-names) | Nothing | TODO and warning for each import of a name listed on [Removed names](04-removed-names.md), and for an override that 4.0 no longer calls |

Every comment starts with `// TODO(spinajs-4):`.

## `lib-mjs-imports`

3.x packages shipped two builds, `lib/mjs` and `lib/cjs`. 4.x packages ship one, and their `exports` accept only the package root and the listed subpaths.

```ts
// Before
import { BaseController } from '@spinajs/http/lib/mjs/index.js';
import { DI } from '@spinajs/di/lib/mjs/container.js';
const queue = await import('@spinajs/queue/lib/mjs/index.js');
```

```ts
// After
import { BaseController } from '@spinajs/http';
import { DI } from '@spinajs/di';
const queue = await import('@spinajs/queue');
```

- It covers `import`, `export ... from`, `import x = require('...')`, `require('...')`, `import('...')` and the type `import('...').Name`. A path held in a variable or built from parts is not found.
- `lib/mjs`, `lib/mjs/index` and `lib/mjs/index.js` always become the package root.
- A deeper path becomes the root only when the import lists names (`import { a, b }`, `export { a } from`) and the installed package exports all of them. Install the 4.x packages first; without them every deep path is left.

What it cannot rewrite gets a TODO, and a warning with the same text:

```ts
// TODO(spinajs-4): "@spinajs/di/lib/mjs/interfaces.js" is not an exported path in 4.x and "@spinajs/di" does not re-export it; check the package exports
import { y } from '@spinajs/di/lib/mjs/interfaces.js';
// TODO(spinajs-4): "@spinajs/di/lib/cjs/index.js": lib/cjs is gone in 4.x; import from "@spinajs/di" or an exported path
import { z } from '@spinajs/di/lib/cjs/index.js';
```

Look the name up in the `exports` of the package's `package.json`. A side-effect import (`import '@spinajs/orm/lib/mjs/config/orm.js'`) and a default or namespace import of a deep path are always left, because the root may run or export something else.

## `esm-module-support`

3.x config files asked at run time which build they ran in. 4.x has one build, straight under `lib/`.

```ts
// Before
import { DI } from '@spinajs/di';
import { join } from 'path';

DI.setESMModuleSupport();

function dir(path: string) {
  const inCommonJs = typeof module !== 'undefined';
  return join(process.cwd(), 'lib', inCommonJs ? 'cjs' : 'mjs', path);
}
```

```ts
// After
import { DI } from '@spinajs/di';
import { join } from 'path';

function dir(path: string) {
  return join(process.cwd(), 'lib', path);
}
```

- The call `setESMModuleSupport()` is removed, whatever it is called on.
- A conditional on `typeof module` (`!==`, `===`, `!=`, `==`), written in place or held in a variable, is replaced by its ES module branch. The path segment `mjs` is dropped from that branch: `'lib/mjs/x'` becomes `'lib/x'`.
- The variable that held the check is removed when nothing uses it any more. An unused import, such as `DI` above, stays; your linter finds it.

A branch that is only `'mjs'` can be dropped as an argument of a call, as in `join()`. In a template string or a concatenation the separators around it would stay, so the code is left and the run warns:

```ts
// Left in place: "typeof module switch left in place: the mjs segment cannot be dropped here, check the built path by hand"
export const dir = `${process.cwd()}/lib/${typeof module !== 'undefined' ? 'cjs' : 'mjs'}/cli`;
```

Write the path without the segment: `` `${process.cwd()}/lib/cli` ``. There is no TODO for this one, only the warning.

## `problem-json-note`

Error replies are `application/problem+json` in 4.x. The transform marks every `@HandleException`, on a class or a method, because a handler or a client may rely on the old body:

```ts
// TODO(spinajs-4): error bodies are application/problem+json, see docs/http/11-error-handling.md
@HandleException(PaymentError)
export class OrdersController extends BaseController {}
```

Check what the handler returns and what your clients read, then delete the comment. The body: [Problem bodies](../http/11-error-handling.md#problem-bodies).

## `http-middleware-hooks`

Middleware hooks take one context object in 4.x. The transform writes a TODO above each hook that was removed or has the old parameters:

| Class extends | Member | What to do |
| --- | --- | --- |
| `ServerMiddleware` | `before()`, `after()` | Use `onBefore(ctx)`, `onAfter(ctx)`, `onFinish(ctx)` or `handler()` ([Server middlewares](../http/15-server-middlewares.md#hooks)) |
| `NotFoundMiddleware`, `ErrorHandlerMiddleware` | `before()`, `after()` | Override `reply()` and return the `Response` |
| `RouteMiddleware` | `onResponse()` | Move it to `onAfter(ctx)`; the reply is `ctx.response` ([Route middlewares](../http/14-route-middlewares.md#hooks)) |
| `RouteMiddleware` | `onBefore()`, `onAfter()` with more than one parameter | Take one context |

```ts
export class Stamp extends ServerMiddleware {
  // TODO(spinajs-4): before()/after() are removed, use onBefore(ctx), onAfter(ctx), onFinish(ctx) or handler(), see docs/http/15-server-middlewares.md#how-it-works
  public before() {
    return (_req: Request, res: Response, next: NextFunction) => {
      res.setHeader('X-Served-By', 'spinajs');
      next();
    };
  }
}
```

After your change:

```ts sample title="src/middlewares/Stamp.ts"
import { IMiddlewareContext, ServerMiddleware } from '@spinajs/http';

export class Stamp extends ServerMiddleware {
  public Order = 2;

  public onBefore({ res }: IMiddlewareContext) {
    res.setHeader('X-Served-By', 'spinajs');
  }
}
```

- The base class is matched by name, directly or through classes the project declares. A base class known only from an installed package, or imported under another name, is not followed.
- Static members are not marked.
- The note goes above the JSDoc of the member.

## `removed-names`

4.0 removed names that Node, a library or another SpinaJS function replaces. The transform writes a TODO above each import of one that [Removed names](04-removed-names.md) lists. The warning of the run gives the names of the import:

```ts
// Warning: "not in @spinajs/util any more: groupBy, nextTick; see docs/codemods/04-removed-names.md"
// TODO(spinajs-4): imports a name @spinajs/util no longer has, see docs/codemods/04-removed-names.md
import { groupBy, nextTick, sleep } from '@spinajs/util';
```

The code stays as it is, because many replacements have other arguments. The page says what to write instead. Delete the TODO when the import is right.

- It reads `import { ... } from '@spinajs/<package>'`. `import * as util`, `import()`, `require()` and a re-export (`export { groupBy } from '@spinajs/util'`) are not marked; the compiler finds those.
- It also marks an override that can still compile but that 4.0 never calls, in a class that extends one of the three stores listed under [Members](04-removed-names.md#members), and says what to do instead. It goes by the name after `extends`. So it also marks a subclass of your own class of the same name, and it misses a renamed import, a subclass of a subclass, and a hook written as a property: search for those yourself.
- Another removed method or a name in a configuration file is not marked: see [Members](04-removed-names.md#members) and [Names in configuration files](04-removed-names.md#names-in-configuration-files).

## Related

- [Run the upgrade](01-run-the-upgrade.md)
- [Removed names](04-removed-names.md)
- [What's new in 4.0](../whats-new-4.0.md)
