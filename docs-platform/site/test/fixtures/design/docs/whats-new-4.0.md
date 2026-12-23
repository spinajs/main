# What is new in 4.0

SpinaJS 4.0 has a build step. `spinajs build` reads your TypeScript once and writes what the framework would otherwise discover at boot into `app.manifest.json`.

Nothing here is mandatory: with `system.manifest.mode` at `off` (the default) an app boots without a manifest.

## The tour

### Manifest and compiler

With a manifest in effect, the boot reads the lists instead of scanning directories. The compiler never runs your code.

```sh
npm run build        # tsc: the build reads lib/config, not src/config
spinajs build        # writes app.manifest.json and prints diagnostics
```

Read more: [Tooling](tooling.md#build-and-check).

### Validation from TypeScript types

An argument without an explicit schema is validated against the schema derived from its type.

```ts title="src/dto/create-item.ts"
export class CreateItem {
  public name: string;
  public count: number;
  public tags?: string[];
}
```

Read more: [Controllers and routing](http/02-controllers-and-routing.md).

## Known limits

- The build reads compiled config from `lib/config`.
