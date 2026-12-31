# Every block

Status: Experimental

One page with every block the site knows. Compare it with the design after each change of a style.

## Callouts

> [!NOTE]
> `spinajs build` never runs your code.

> [!TIP]
> Run `spinajs doctor` after every build.

> [!IMPORTANT]
> Put a throttle in front of any public login route.

> [!WARNING]
> With `prefer`, a missing manifest is a log line and not an error.

> [!CAUTION]
> `erase()` deletes the rows. It cannot be undone:
>
> - first the children,
> - then the parent.
>
> ```ts
> await User.erase(7);
> ```

> A plain quote has no marker and no label.

## Status lines

### Old API

Status: Deprecated. Use the new one.

### New API

Status: New in 4.1

Text below the badge.

## Text

A paragraph with `inline code`, **strong**, *emphasis*, ~~removed~~ text, a [page link](getting-started.md), a [heading link](#tables), a [repository link](../packages/http/package.json) and an [external link](https://nodejs.org/). A long name such as `configuration.http.socket.access.default.allowAnonymousConnectionsFromTrustedProxies` must wrap or scroll.

---

#### A fourth level heading with `code`

- A bullet.
- A bullet with a nested list:
  - second level,
    - third level.

1. The first item.
2. The second item, with its own points:
   - one,
   - two.

- [ ] An open check.
- [x] A done check.

## Checklist

- [ ] **Boot in `require` mode.** Set `SPINAJS_MANIFEST_MODE=require`, so that a missing manifest fails the boot and does not go unnoticed. [Why](getting-started.md)
- [ ] **Every open route is open on purpose.** Doctor reports a route without a guard. [Why](http/13-policies.md)

## Tables

| Template | Starts with |
| --- | --- |
| `api` | One controller |
| `api-orm` | A model and a migration |

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| MJML renderer | `TemplateRenderer` (list element), singleton, registered by `@Injectable(TemplateRenderer)` on import | `MjmlRenderer` | your subclass | `DI.unregister(MjmlRenderer)` plus your own class |
| Throttle store | `ThrottleStore`, singleton | `MemoryThrottleStore` | a shared store | `@Injectable(ThrottleStore)` on a subclass |

## Features

### Cards

The feature table of a package README becomes cards.

| Feature | What it does |
| --- | --- |
| [Getting started](getting-started.md) | Create an app with `npm create spinajs`, then add a route |
| [Tables](#tables) | A card with a [link of its own](getting-started.md) in the text |

## Steps

1. Create the service.

```ts title="src/services/clock.ts"
export class Clock {}
```

2. Build and start the app.

```sh
npm run build
npm start
```

## Code

```ts title="src/controllers/users.ts"
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';

/** One controller, one route. */
@BasePath('users')
export class UsersController extends BaseController {
  @Get(':id')
  public get(id: number) {
    return new Ok({ id, name: 'Ada', active: true }); // 200
  }
}
```

Tabs, made from two titled blocks that stand together:

```ts title="src/config/http.ts"
export default { http: { port: 3000 } };
```

```json title="package.json"
{ "type": "module", "scripts": { "start": "node lib/index.js" } }
```

Commands, one on two lines:

```sh
# from the folder of the app
SPINAJS_MANIFEST_MODE=require \
  node lib/index.js
npx spinajs doctor
```

A diff:

```diff
- public name: string | null;
+ public name?: string;
```

A long line scrolls inside its block:

```ts
const pipeline = new ResiliencePipelineBuilder<string>().addTimeout(TimeSpan.fromSeconds(2)).addRetry({ maxRetryAttempts: 3, delay: TimeSpan.fromMilliseconds(200) }).build();
```

Text without a language:

```
Next steps:
  cd my-app
```

Arrows and box drawing keep their columns:

```
request ──→ policy ──→ controller   łódź
  ├── ok        → 200               abc
  └── forbidden → 403               abc
request --> policy --> controller   lodz
```

## File tree

```tree
my-app/
  src/
    controllers/
      users.ts      # one route
    index.ts
  package.json
```

## Diagram

A flow with a group and one highlighted node:

```mermaid
flowchart LR
  subgraph build["Build time"]
    code["Your code"] --> compiler["spinajs build"]
  end
  compiler --> manifest["app.manifest.json"]:::highlight
  manifest --> container["DI container"]
  classDef highlight stroke-width:3px
```

A sequence:

```mermaid
sequenceDiagram
  Client->>Server: GET /users/7
  Server->>Policy: isEnabled()
  Policy-->>Server: ok
  Server-->>Client: 200
```
