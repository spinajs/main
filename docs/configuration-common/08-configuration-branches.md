# Configuration branch contracts

A configuration branch is a named set of values that one unit of work reads over the shared ones: a region, a brand, a tenant. This package defines the names and the two extension points. `FrameworkConfiguration` applies them; [Configuration branches](../configuration/11-configuration-branches.md) describes how a read picks its values and how they are checked.

## Names

| Export | Meaning |
| --- | --- |
| `BRANCHES_KEY` | `'$branches'`: the root key under which a source returns branch values, by branch name |
| `BRANCH_NAME_PATTERN` | The pattern of a branch name, as a string for a JSON Schema: `<kind>:<id>`, lower case, `kind` up to 32 characters and `id` up to 64 |
| `isBranchName(value)` | Type guard for that pattern |

## Services and extension points

| Service | DI token and lifetime | Default implementation | How to extend |
| --- | --- | --- | --- |
| Branch resolver | `ConfigurationBranchResolver`, singleton, collected with `Array.ofType` | none | `@Injectable(ConfigurationBranchResolver)` on a subclass. `@spinajs/tenancy` ships one for tenants |
| Branch provider | `ConfigurationBranchProvider`, singleton, collected with `Array.ofType` | none | `@Injectable(ConfigurationBranchProvider)` on a subclass |

Register both before the configuration resolves.

### `ConfigurationBranchResolver`: which branch is current

| Member | Meaning |
| --- | --- |
| `priority: number` | Order among resolvers. Where two active branches set the same path, the higher priority wins |
| `current(): string \| undefined` | The branch of the current unit of work, or `undefined` outside one. It runs on every read of a branched section: keep it cheap |

### `ConfigurationBranchProvider`: values known only at run time

Most branch values come from a source. Write a provider for values that appear while the app runs.

| Member | Meaning |
| --- | --- |
| `attach(configuration)` | Runs after each load. Read your settings here. It may also run for a reload that is then refused |
| `roots(): ReadonlySet<string>` | The top-level keys the provider may answer; read after `attach`. No other key calls the provider |
| `provides(branch): boolean` | Whether the provider holds values of this branch |
| `valuesOf(branch): ReadonlyMap<string, unknown> \| undefined` | The values by dotted path, from your own cache. Synchronous. Must not call `Configuration.get` |

`valuesOf` returns the same `Map` until the values change, because the configuration checks each map once. Throw when the branch should have values that are not loaded yet: the read then fails instead of answering a shared value.

## Example

### Read the brand of the current request

The source gives the values, the resolver names the branch. `inBrand` wraps the work of one request.

```ts sample
import { AsyncLocalStorage } from 'node:async_hooks';
import { DI, Injectable } from '@spinajs/di';
import { BRANCHES_KEY, ConfigurationBranchResolver, ConfigurationSource, isBranchName, StaticConfigurationSource } from '@spinajs/configuration-common';

const brandScope = new AsyncLocalStorage<string>();

DI.register(
  StaticConfigurationSource({
    mail: { from: 'hello@shop.example.com' },
    [BRANCHES_KEY]: { 'brand:luna': { mail: { from: 'hello@luna.example.com' } } },
  }),
).as(ConfigurationSource);

@Injectable(ConfigurationBranchResolver)
export class BrandBranchResolver extends ConfigurationBranchResolver {
  public readonly priority = 10;

  public current(): string | undefined {
    return brandScope.getStore();
  }
}

export function inBrand<T>(brand: string, work: () => T): T {
  const branch = `brand:${brand.toLowerCase()}`;
  if (!isBranchName(branch)) throw new Error(`Unknown brand ${brand}`);
  return brandScope.run(branch, work);
}
```

With a name that is not a valid branch name, every read of a root a branch sets throws `InvalidArgument`. That is why `inBrand` checks it first.

## Related

- [Configuration branches](../configuration/11-configuration-branches.md): reads, checks, refused branches and `setBranch`.
- [Serve region-specific values with branches](../configuration/recipes/08-region-values-with-branches.md): a full recipe.
- [Configuration sources](05-configuration-sources.md): where `$branches` values usually come from.
