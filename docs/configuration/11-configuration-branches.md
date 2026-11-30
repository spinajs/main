# Configuration branches

A branch is a named set of configuration values that a unit of work reads over the shared values: a region (`region:eu`), a tenant (`tenant:acme`), any `<kind>:<id>` of your own. Every configuration source gives branch values the same way, and `get`, `@Config` and every service that reads the configuration see them without a change.

## Giving branch values from a source

Any source returns them under the root key `$branches`, beside its normal keys:

```json
// config/tenants.json
{
  "$branches": {
    "tenant:acme": { "mail": { "from": "hello@acme.test" } },
    "region:eu": { "mail": { "from": "noreply@eu.app.test" } }
  }
}
```

- JSON and JS config files: a folder `branches/<kind>/<id>/` in an app config dir ([branch folders](03-config-files.md#branch-folders)), or a `$branches` key in any file the source reads, env suffix included. `$branches` of several files merge like any other key.
- A custom source: return `{ $branches: { ... } }` from `Load()`.

A branch name is `<kind>:<id>`, lower case: `^[a-z][a-z0-9_-]{0,31}:[a-z0-9_-]{1,64}$`. Any other name, and a `$branches` that is not an object, fails the load with `InvalidConfiguration` naming it. `get('$branches')` answers nothing: branches are never part of the shared tree.

A branch has the shape of the shared tree and is laid over it value by value: `{ "mail": { "from": "x" } }` changes `mail.from` and nothing else of `mail`. An array replaces the shared array whole. So does an object that holds an empty key or a key with a dot (`{ "limits": { "hosts": { "acme.test": 5 } } }` replaces `limits.hosts`): a path is dotted, so such a key cannot be reached alone. At the root of a branch such a key (`{ "mail.from": "x" }`) refuses the branch: write `{ "mail": { "from": "x" } }`.

## When branch values are checked

Once per load, after the shared tree is checked, against the same module schemas: a value is served as the schema accepts it (`"5"` at an integer path reads `5`). A key a closed schema does not declare is removed with a warning that names the branch and the path, as in the shared tree. A branch the schemas refuse is refused alone: the error is logged, the boot goes on, and a read inside that branch of a root it sets throws `InvalidConfiguration` naming the branch and the key until a reload accepts it.

A protocol value (`aws-secrets://...`) inside a branch is read once, at that check. One that is not ready then (`fs-path://`, which needs the fs service) stays lazy: every read inside the branch resolves it, and answers `null`, or the default the read gives, until it is ready. Such a value is served as the protocol gives it: the schemas were checked before it existed, so it is neither checked nor coerced.

## Which branch a read uses

A `ConfigurationBranchResolver` names the branch of the current unit of work:

```ts
@Injectable(ConfigurationBranchResolver)
export class RegionBranchResolver extends ConfigurationBranchResolver {
  public readonly priority = 50;
  public current() {
    const region = regionStorage.getStore()?.region;
    return region === undefined ? undefined : `region:${region}`;
  }
}
```

Several resolvers can be registered; `Configuration.activeBranches()` lists their branches, the weakest first. A read:

1. of a root no branch sets is answered from the shared tree, and no resolver is called;
2. otherwise takes every active branch's values, the weakest first; a path of a stronger branch hides the weaker branches' paths at or below it;
3. answers the most specific value at or above the path, with the values below it laid into a copy: `get('mail')` sees a branch's `mail.from`. Only the objects on the way to a branch value are copied: a class instance beside it is the shared tree's own instance, a lazy value stays unresolved, the shared tree never changes. An array in a branch replaces the shared array whole.

`set`, `merge` and the schema checks work on the shared tree only.

## Reads that copy a value once

`Configuration.isBranched(path)` answers whether any branch sets something under the root of `path`. A `@Config` property is a getter that calls `get` on every read, so it follows the unit of work. These read once and keep the value of the unit of work they ran in: `@AutoinjectService`, `@AutoinjectNamedService(s)`, `resolveNamedService(s)`, reads in a constructor or in `resolve()`, and any value a service keeps in a field. Code that copies a value this way asks `isBranched(path)` and reads it again per unit of work, or refuses a branched path.

## Checking values without writing them

```ts
const configuration = await DI.resolve(Configuration);
if (configuration instanceof FrameworkConfiguration) {
  configuration.check('mail.enabled', 'false');                                        // false
  configuration.checkBranchValues(new Map([['mail.from', 'a@b.test'], ['mail.retries', '5']]));
}
```

Both run the check `set()` runs, together for one map, write nothing and answer the values as the schemas accept them. They throw `InvalidConfiguration` naming the key for a refused value or a `__proto__` / `constructor` / `prototype` key, and `InvalidOperation` while the configuration loads.

`BrowserFrameworkConfiguration` keeps no branches.
