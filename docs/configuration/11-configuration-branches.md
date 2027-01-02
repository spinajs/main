# Configuration branches

A branch is a named set of configuration values that a unit of work reads over the shared values: a region (`region:eu`), a tenant (`tenant:acme`), any `<kind>:<id>` of your own. Every configuration source gives branch values the same way, and `get`, `@Config` and every service that reads the configuration see them without a change.

## Giving branch values from a source

Any source returns them under the root key `$branches`, beside its normal keys:

```json title="config/tenants.json"
{
  "$branches": {
    "tenant:acme": { "mail": { "from": "hello@acme.test" } },
    "region:eu": { "mail": { "from": "noreply@eu.app.test" } }
  }
}
```

- JSON and JS config files: a folder `branches/<kind>/<id>/` in an app config dir ([branch folders](03-config-files.md#branch-folders)), or a `$branches` key in any file the source reads, env suffix included. `$branches` of several files merge like any other key.
- A custom source: return `{ $branches: { ... } }` from `Load()`.
- The database source: rows whose `Scope` is the branch name ([rows of a branch](../configuration-db-source/01-database-source.md#rows-of-a-branch)).

A branch name is `<kind>:<id>`, lower case: `^[a-z][a-z0-9_-]{0,31}:[a-z0-9_-]{1,64}$`. Any other name, and a `$branches` that is not an object, fails the load with `InvalidConfiguration` naming it. `get('$branches')` answers nothing: branches are never part of the shared tree.

A branch has the shape of the shared tree and is laid over it value by value: `{ "mail": { "from": "x" } }` changes `mail.from` and nothing else of `mail`. An array replaces the shared array whole. So does an object that holds an empty key or a key with a dot (`{ "limits": { "hosts": { "acme.test": 5 } } }` replaces `limits.hosts`): a path is dotted, so such a key cannot be reached alone. At the root of a branch such a key (`{ "mail.from": "x" }`) refuses the branch: write `{ "mail": { "from": "x" } }`.

## When branch values are checked

Once per load, after the shared tree is checked, against the same module schemas: a value is served as the schema accepts it (`"5"` at an integer path reads `5`). A key a closed schema does not declare is removed with a warning that names the branch and the path, as in the shared tree. A branch the schemas refuse is refused alone: the error is logged, the boot goes on, and a read inside that branch of a root it sets throws `InvalidConfiguration` naming the branch and the key until a reload accepts it.

A schema registered after boot (a module a directory scan or a CLI command imports) checks the branch values of its module again, and the next read checks a provider's values again; a branch it refuses is refused alone from then on, as at load. A schema that refuses the shared tree leaves the branches as they are (reads of its module throw anyway) until a change makes the module valid; that change checks them.

A protocol value (`aws-secrets://...`) inside a branch is read once, at that check. One that cannot be loaded refuses the whole load, as in the shared tree, not the branch alone. One that is not ready then (`fs-path://`, which needs the fs service) stays lazy: every read inside the branch resolves it, and answers `null`, or the default the read gives, until it is ready. Such a value is served as the protocol gives it: the schemas were checked before it existed, so it is neither checked nor coerced.

## Which branch a read uses

A `ConfigurationBranchResolver` names the branch of the current unit of work:

```ts
@Injectable(ConfigurationBranchResolver)
export class RegionBranchResolver extends ConfigurationBranchResolver {
  public readonly priority = 50;
  public current() {
    const region = regionStorage.getStore()?.region;
    return region === undefined ? undefined : `region:${region.toLowerCase()}`;
  }
}
```

`@spinajs/tenancy` registers one for tenants: [configuration overrides per tenant](../tenancy/08-configuration-overrides.md).

Return a valid branch name, or `undefined` for no branch. Any other answer (`region:EU`) makes `activeBranches()` and every read of a root a branch sets throw `InvalidArgument`: the shared values would hide the mistake. So normalize the id, and refuse the request when it makes no valid name; `isBranchName(name)` checks one.

Several resolvers can be registered; `Configuration.activeBranches()` lists their branches, the weakest first. A read:

1. of a root no branch sets is answered from the shared tree, and no resolver is called;
2. otherwise takes every active branch's values, the weakest first; a path of a stronger branch hides the weaker branches' paths at or below it;
3. answers the most specific value at or above the path, with the values below it laid into a copy: `get('mail')` sees a branch's `mail.from`. Only the objects on the way to a branch value are copied: a class instance beside it is the shared tree's own instance, a lazy value stays unresolved, the shared tree never changes. An array in a branch replaces the shared array whole.

   The check of a branch value works on a copy too, with one limit: a class instance kept in the shared tree is copied when it lies above a branch value, but a class instance beside it, and the objects a copied instance holds beside the path (the copy is shallow and shares them with the original), are checked in place, so schema rules that depend on a branch value (conditional defaults, coercion, removed keys) can apply to it. Keep class instances out of the sections branches set, or declare them without conditional rules. A branch whose check cannot read a copied class instance (a getter over a `#private` field) is refused alone.

`set`, `merge` and the schema checks work on the shared tree only.

## Reads that copy a value once

`Configuration.isBranched(path)` answers whether any branch sets something under the root of `path`, or a provider lists that root. A `@Config` property is a getter that calls `get` on every read, so it follows the unit of work. These read once and keep the value of the unit of work they ran in: `@AutoinjectService`, `@AutoinjectNamedService(s)`, `resolveNamedService(s)`, reads in a constructor or in `resolve()`, and any value a service keeps in a field. Code that copies a value this way asks `isBranched(path)` and reads it again per unit of work, or refuses a branched path.

A value that serves every unit of work, such as one a shared service builds on first use, must be the shared one. One property: `@Config('limits', { branches: false })`. A whole piece of work:

```ts
const limits = configuration.withoutBranches(() => buildLimits(configuration.get('limits')));
```

Every read inside `fn` answers the shared value: of `get`, of `@Config` and of any other service, after an `await` too, and in every container. `activeBranches()` answers `[]` there and no resolver or provider is called, also when `fn` enters another region or tenant. Work that `fn` starts and does not await, such as a timer, keeps reading the shared values. Nothing else of the unit of work changes: its request store, its tenant and its transaction stay.

## Checking values without writing them

```ts
const configuration = await DI.resolve(Configuration);
if (configuration instanceof FrameworkConfiguration) {
  configuration.check('mail.enabled', 'false');                                        // false
  configuration.checkBranchValues(new Map([['mail.from', 'a@b.test'], ['mail.retries', '5']]));
}
```

Both run the check `set()` runs, together for one map, write no value into the shared tree (a class instance of it beside the checked path is checked in place: see the limit under "Which branch a read uses") and answer the values as the schemas accept them. They throw `InvalidConfiguration` naming the key for a refused value or a `__proto__` / `constructor` / `prototype` key, and `InvalidOperation` while the configuration loads.

`BrowserFrameworkConfiguration` keeps no branches.

## Values known only at run time: providers

A `ConfigurationBranchProvider` answers branch values that no source has at load, for example settings of customers created while the application runs. It loads and caches them itself; the configuration asks it synchronously:

```ts
@Injectable(ConfigurationBranchProvider)
export class CustomerBranchProvider extends ConfigurationBranchProvider {
  private rootSet = new Set<string>();

  public attach(configuration: Configuration) {
    this.rootSet = new Set(configuration.get<string[]>('customers.overridableRoots', []));
  }
  public roots() { return this.rootSet; }
  public provides(branch: string) { return branch.startsWith('customer:'); }
  public valuesOf(branch: string) {
    return customerCache.get(branch.slice('customer:'.length));   // the same Map until the customer's values change
  }
}
```

- `attach` runs after every load, also after a reload that is then refused. Read your settings there, not in the constructor.
- `valuesOf` must not call `Configuration.get`: it runs inside a read.
- Inside one branch, a provider's values lie over the values the sources gave for that branch.
- The configuration checks every map a provider answers, once per map, and drops a refused value for its path only, with one warning. Values of one root that pass alone but that the schemas refuse together (a rule across two keys) are all dropped, with one warning naming the root; the values under the provider's other roots are still served. While the configuration reloads, a map checked before keeps its checked values and a new map throws `InvalidOperation`.
- `valuesOf` is called only for a branch the provider `provides` and a root its `roots()` lists. A provider fails closed by throwing from `valuesOf` when it should have values it has not loaded: the read throws.

## Changing a branch value without a reload

`FrameworkConfiguration.setBranch(branch, path, value)` checks one value and sets it in the branch's source values, removing the branch's paths below `path`; `InvalidConfiguration` (a refused value, or a key the schema does not declare) leaves the branch as it was. Setting the value the branch already holds does nothing. The database source's watch poll uses it.

A name that is no branch name throws `InvalidArgument`. A value set in a branch that a load refused is kept, but reads of the roots the refused branch sets keep throwing until a reload accepts it.

## Related

- [Configuration branch contracts](../configuration-common/08-configuration-branches.md): the members of a resolver and a provider, and the pattern of a branch name.
- [Serve region-specific values with branches](recipes/08-region-values-with-branches.md): a source, a resolver and a scope per request, step by step.
- [Configuration overrides per tenant](../tenancy/08-configuration-overrides.md): the branches `@spinajs/tenancy` serves.
