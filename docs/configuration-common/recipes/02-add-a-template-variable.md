# Add your own `${...}` variable

The built-in variables cover dates, paths and the process. For values of your own deployment, such as the release, the commit or the pod name, register a `ConfigVariable`. Every `format()` call then knows it: log layouts, log file paths, SQLite file names and your own templates.

## When to use

- Every log line should carry the release or commit, without passing it to each log call.
- File names should hold a value the platform gives you (a pod name, a node name, a shard number).
- A built-in variable gives the wrong value in your environment and must be replaced, or must not appear at all.

## What you need

- Packages: `@spinajs/configuration-common`, `@spinajs/di`
- The module with your variable must be imported before the first `format()` call that uses it. Log targets format early, so import it in the entry file or load it with the app's other modules.

## Steps

1. Extend `ConfigVariable`. `Name` is the placeholder name; `Value(option)` returns the string to insert, where `option` is the text after `:`.
2. Register it with `@Injectable(ConfigVariable)`. Pass the base type: that is how `format()` finds it.
3. To replace a built-in, return its `Name` from a class with a different class name.
4. Use the placeholders anywhere a template is expanded.

```ts sample
import { hostname } from 'node:os';
import { Injectable } from '@spinajs/di';
import { ConfigVariable, format } from '@spinajs/configuration-common';

@Injectable(ConfigVariable)
export class ReleaseVariable extends ConfigVariable {
  private readonly version = process.env.APP_VERSION ?? '0.0.0';
  private readonly commit = (process.env.GIT_COMMIT ?? 'local').slice(0, 7);

  public get Name(): string {
    return 'release';
  }

  // ${release} -> "2.4.1+9f3c2ab", ${release:version} -> "2.4.1", ${release:commit} -> "9f3c2ab"
  public Value(option?: string): string {
    switch (option) {
      case 'version':
        return this.version;
      case 'commit':
        return this.commit;
      default:
        return `${this.version}+${this.commit}`;
    }
  }
}

// Not named `HostnameVariable`: DI refuses a second class of that name.
@Injectable(ConfigVariable)
export class PodHostnameVariable extends ConfigVariable {
  public get Name(): string {
    return 'hostname';
  }

  public Value(): string {
    return process.env.POD_NAME ?? hostname();
  }
}

// "2026-12-04 [2.4.1+9f3c2ab] checkout-7d9f payment captured"
console.log(format({ message: 'payment captured' }, '${date:yyyy-MM-dd} [${release}] ${hostname} ${message}'));

// "logs/2.4.1/checkout-7d9f.log"
console.log(format(null, 'logs/${release:version}/${hostname}.log'));
```

5. Use the variable in configuration, for example in a log target's `layout`:

```js title="config/logger.js"
module.exports = {
  logger: {
    targets: [{ name: 'Console', type: 'ConsoleTarget', layout: '${datetime} [${release:version}] ${level} ${message} (${logger})' }],
  },
};
```

## How it works

`@Injectable(ConfigVariable)` registers the class in the root DI container under the `ConfigVariable` token. On each call, `format()` resolves `Array.ofType(ConfigVariable)` and indexes the instances by `Name`, rebuilding the index only when the list changes. When two classes share a `Name`, the one registered later wins; your module imports this package first, so your class always comes after the built-ins. DI creates one instance per class and reuses it, so `Value()` runs for every placeholder on that one instance.

See [Custom variables](../03-custom-variables.md) for the full contract and [Built-in variables](../02-built-in-variables.md) for the classes you can replace.

## Variations

- **Change a built-in's default.** Subclass it and override `Value()`; the `Name` is inherited:

```ts sample
import { Injectable } from '@spinajs/di';
import { DateTime } from 'luxon';
import { ConfigVariable, DateTimeLogVariable } from '@spinajs/configuration-common';

@Injectable(ConfigVariable)
export class IsoDateTimeVariable extends DateTimeLogVariable {
  public Value(option?: string): string {
    return option ? super.Value(option) : (DateTime.now().toISO() ?? '');
  }
}
```

- **Remove a built-in.** `DI.unregister(UserVariable)` before the first `format()` call stops `${user}` from printing the OS account name; the placeholder then expands to `''`.
- **Test the value directly.** Variables are plain classes: `new ReleaseVariable().Value('version')`.
- **Values of one logger or one request** do not belong in a global variable. Use a logger variable or the log context, see [Layouts](../../log/03-layouts.md) and [Async context and tracing](../../log/12-async-context-and-tracing.md).
- **A value only one call site needs.** Pass a function in the first argument of `format()` instead of registering a variable, see [Build file paths and log lines from `${...}` templates](01-template-paths-and-lines.md).

## Pitfalls

- **`@Injectable()` without `ConfigVariable`** registers the class only as itself. `format()` never sees it and the placeholder prints `''`.
- **A class with the same class name as a built-in is refused.** Its import throws `BindException`. Name an override `PodHostnameVariable`, not `HostnameVariable`.
- **Registered too late.** Lines formatted before the module is imported print `''` for the placeholder. Import variable modules before anything logs.
- **Child containers are not searched.** `format()` resolves from the root container; a variable registered in `DI.child()` is invisible.
- **`option` is `null` when absent, not `undefined`.** Test with `if (option)` or `switch`, not `option === undefined`.
- **`Value()` runs on every formatted line.** Keep it synchronous, cheap and free of throws: an exception fails the whole `format()` call and with it the log write.
- **`DI.unregister()` after the first `format()`** takes effect only after `DI.clearCache()`, because DI keeps returning the cached list.
- **A key passed to `format()` wins.** `format({ release: 'dev' }, '${release}')` prints `dev`, whatever the variable returns.

## See also

- [Custom variables](../03-custom-variables.md)
- [Built-in variables](../02-built-in-variables.md)
- [Templating with `format()`](../01-templating.md)
- [Layouts](../../log/03-layouts.md)
- [Build file paths and log lines from `${...}` templates](01-template-paths-and-lines.md)
