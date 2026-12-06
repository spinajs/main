# Audit and refuse file actions with a middleware

An `FsMiddleware` runs around every public file action of every provider. Use it to refuse an action before any IO runs, to change its arguments, and to record what happened, without touching the code that calls the provider or the provider itself.

## When to use

- Some files must never be written: executables in an upload folder, anything in a mounted archive.
- You need an audit trail of deletes and writes, including the ones that were refused or failed.
- A rule must hold for every caller: application code, CLI commands, other packages.

## What you need

- Packages: `@spinajs/fs`, `@spinajs/di`, `@spinajs/exceptions`, `@spinajs/log-common`

## Steps

1. Subclass `FsMiddleware` and register it with `@Injectable(FsMiddleware)`. Every registered middleware runs; registration order against `fsService` does not matter.
2. Narrow it with `isEnabled(fs)`: it is asked for every provider the action touches, and the middleware runs when any answer is `true`.
3. Check `ctx.targets` in `before(ctx)` and throw to refuse. Each target has its provider, normalised path, kind (`file` or `dir`), access list and role.
4. Record the outcome in `after(ctx, result)` and return the result unchanged, and in `failed(ctx, error, phase)` for refused and failed actions.

```ts sample
import { Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { fs, FsActionContext, FsFailurePhase, FsMiddleware, FsTarget } from '@spinajs/fs';
import { Log, Logger } from '@spinajs/log-common';

const GUARDED = new Set(['uploads']);
const BLOCKED_EXTENSIONS = ['.exe', '.bat', '.cmd', '.ps1', '.sh'];

const describe = (targets: readonly FsTarget[]) => targets.map((t) => `${t.fs.Name}:${t.path}`).join(', ');

@Injectable(FsMiddleware)
export class UploadPolicyMiddleware extends FsMiddleware {
  public readonly order = 50;

  @Logger('fs-audit')
  protected Log: Log;

  public isEnabled(provider: fs): boolean {
    return GUARDED.has(provider.Name);
  }

  public async before(ctx: FsActionContext): Promise<void> {
    for (const target of ctx.targets) {
      const writes = GUARDED.has(target.fs.Name) && target.access.includes('write');
      if (writes && BLOCKED_EXTENSIONS.some((ext) => target.path.toLowerCase().endsWith(ext))) {
        throw new InvalidArgument(`${target.path}: executable files are not accepted`);
      }
    }
  }

  public async after(ctx: FsActionContext, result: unknown): Promise<unknown> {
    if (ctx.targets.some((t) => t.access.includes('delete') || t.access.includes('write'))) {
      this.Log.info({ action: ctx.action, paths: describe(ctx.targets) }, '${action} ${paths}');
    }
    return result;
  }

  public async failed(ctx: FsActionContext, error: unknown, phase: FsFailurePhase): Promise<void> {
    this.Log.warn({ action: ctx.action, paths: describe(ctx.targets), phase, error: String(error) }, '${action} ${paths} failed in ${phase}');
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant Caller
  participant P as Provider
  participant M as FsMiddleware chain
  participant IO as doX hook
  Caller->>P: write('setup.exe', data)
  P->>P: normalise paths, build targets
  P->>M: before(ctx) in ascending order
  M-->>P: throws InvalidArgument
  P->>M: failed(ctx, error, 'before')
  P-->>Caller: rejects with InvalidArgument
```

- There is no proxy: `getFs()` returns the provider, and the base `fs` class runs the chain inside its public methods. A provider subclass cannot skip it, because it implements only the protected `doX` hooks.
- The chain is sorted by `order`, lowest first. `ReadOnlyFsGuard` runs at `-900`, `AuthzFsMiddleware` from `@spinajs/authz-fs` at `100`.
- A `before` that throws stops the action before any IO. `failed` then runs for every middleware of the chain, also one whose `before` never ran, so an auditor at `order` `1000` sees what an authorizer at `100` refused.
- `phase` tells where it failed: `'before'` (refused, no IO), `'action'` (the IO threw) or `'after'` (the IO was done, a later hook threw).
- Calls made inside an action (a provider calling its own `exists()`, `fsTemp` calling its backend, `copy` calling `dstFs.upload`) do not run the chain again.

See [Middlewares](../07-middlewares.md) for the targets of each action and every member of the context.

## Variations

- **Never overwrite.** Replace the options of a `writeStream` in `before`: `ctx.args` is `[readStream | undefined, options]` for it, and `[localSourcePath, options]` for `upload`.

```ts sample
import { Injectable } from '@spinajs/di';
import { fs, FsActionContext, FsMiddleware, IFsUploadOptions, IWriteStreamOptions } from '@spinajs/fs';

@Injectable(FsMiddleware)
export class ExclusiveUploadsMiddleware extends FsMiddleware {
  public isEnabled(provider: fs): boolean {
    return provider.Name === 'uploads';
  }

  public async before(ctx: FsActionContext): Promise<void> {
    if (ctx.action === 'writeStream') {
      ctx.args[1] = { ...(ctx.args[1] as IWriteStreamOptions), exclusive: true };
    }
    if (ctx.action === 'upload') {
      ctx.args[1] = { ...(ctx.args[1] as IFsUploadOptions | undefined), exclusive: true };
    }
  }
}
```

- **Probe the target.** `ctx.exists(target)`, `ctx.isDir(target)` and `ctx.hasEntries(target)` run inside the action, so they do not trigger the chain again, and are memoised per action.
- **Hand data from `before` to `after`.** `ctx.state` is a `Map<symbol, unknown>` for one action: store a start time under a module-level `Symbol` to measure durations.
- **Access control by user and role.** `@spinajs/authz-fs` ships `AuthzFsMiddleware`. See [Checks on file actions](../../authz-fs/02-checks-on-file-actions.md).

## Pitfalls

- **Calling the provider from `before`.** `before` runs outside the action, so `ctx.fs.exists(path)` is a new top-level action that runs this middleware again, and recurses. Use `ctx.exists(target)`.
- **Checking `ctx.fs` only.** `copy`, `move` and `zip` also write to a destination on another provider. Check each entry of `ctx.targets`.
- **Registering a factory or an instance.** `Array.ofType(FsMiddleware)` resolves only classes. While a factory or an instance is registered, every file action throws `InvalidOperation`.
- **A slow `before`.** It runs on every call to every enabled provider.
- **Expecting `after` results for streams.** For `writeStream` the `after` hooks run on `'close'` and their return values are ignored. A failing hook goes to the stream's `'error'` listeners, waited for at most `fs.middlewareTimeoutMs` (default `30000`).

## See also

- [Middlewares](../07-middlewares.md)
- [Path normalisation](../07-middlewares.md#path-normalisation)
- [Give code a read-only view of files](05-read-only-view.md)
- [Share a file with a time-limited link](07-signed-links.md)
