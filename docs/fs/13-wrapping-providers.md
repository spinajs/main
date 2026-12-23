# Wrapping providers

A wrapping provider keeps no files itself. Every action goes to another provider, its backend, named by the entry's `provider` key. A subclass changes only the hooks it needs: refuse some writes, map paths, add a cleanup schedule. `fsTemp` is one: it adds a [cleanup strategy](05-temp-cleanup-strategies.md) on top of any backend.

`fsWrapper` is the abstract base class of such providers.

## How it works

1. `fsService` creates the backend first: the wrapper entry's `provider` key makes it a dependency, whatever the config order. An entry that names itself, a missing provider or a cycle fails the boot with `ResolveException` before any provider is created.
2. `fsWrapper.resolve()` throws `ResolveException` when `provider` is not set or names the wrapper itself. `fsTemp` and `fsReadOnly` require `provider` in their [options schema](01-providers-and-configuration.md#provider-options), so there an entry without it fails with `InvalidConfiguration` before.
3. It takes the backend with `getFs(provider)`: the backend provider itself, published under its own name.
4. Every public action of the wrapper runs as on any provider: paths are normalised and the [middlewares](07-middlewares.md) run, with the wrapper as the action's fs. Its `doX` hook then calls the backend's public method with the same arguments.
5. That backend call runs inside the wrapper's action, so no middleware runs a second time for it.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `fs.providers[].service` | `string` | | class name of a wrapper | Selects the wrapper. |
| `fs.providers[].name` | `string` | required | | The wrapper's own name. |
| `fs.providers[].provider` | `string` | required | name of another provider | The backend that holds the files. It may be a wrapper too. |

```ts
// config
{ service: 'fsNative', name: 'documents-disk', basePath: './data/documents' },
{ service: 'fsSizeLimited', name: 'documents', provider: 'documents-disk', maxBytes: 1024 * 1024 }
```

## Members

| Member | What it does |
| --- | --- |
| `Options` | The provider entry. `Name` returns `Options.name`. |
| `Backend` | The provider this one sits on; `undefined` before `resolve()`. |
| `Provider` (protected) | The same backend, for the hooks of a subclass. |
| `Kind` (protected) | How the messages of `resolve()` name the provider: `File provider` by default, `Temp filesystem` for `fsTemp`. |
| `BasePath`, `ReadOnly`, `ScopedPaths` | The backend's. |
| `resolvePath()`, `tmppath()` | The backend's. |
| `doDownload`, `doUpload`, `doHash`, `doMetadata`, `doRead`, `doReadStream`, `doWrite`, `doWriteStream`, `doAppend`, `doExists`, `doDirExists`, `doStat`, `doIsDir`, `doList`, `doHasEntries`, `doMkdir`, `doRm`, `doCopy`, `doMove`, `doRename`, `doZip`, `doUnzip`, `doSignedUrl` | Each calls the backend's public method of the same action. |

The type parameter is the shape of the entry. It needs only `name` and `provider`, so an options interface without `service` (such as `IFsTempOptions`) fits.

## Writing one

A wrapper that changes nothing:

```ts sample
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsWrapper } from '@spinajs/fs';

// config: { service: 'fsPassThrough', name: 'view', provider: 'documents' }
@Injectable('fs')
@PerInstanceCheck()
export class fsPassThrough extends fsWrapper {}
```

A wrapper that overrides one hook and leaves the rest to the backend. `fsWrapper` has no options schema, so a wrapper that declares one lists `provider` too:

```ts sample
import { OptionsSchema } from '@spinajs/configuration';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { fsWrapper, IProviderConfiguration } from '@spinajs/fs';

interface IFsSizeLimitedOptions extends IProviderConfiguration {
  maxBytes: number;
}

// config: { service: 'fsSizeLimited', name: 'documents', provider: 'documents-disk', maxBytes: 1048576 }
@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema({
  type: 'object',
  required: ['provider', 'maxBytes'],
  properties: {
    provider: { type: 'string', minLength: 1 },
    maxBytes: { type: 'integer', minimum: 1 },
  },
})
export class fsSizeLimited extends fsWrapper<IFsSizeLimitedOptions> {
  protected override doWrite(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    const size = typeof data === 'string' ? Buffer.byteLength(data, encoding) : data.length;
    if (size > this.Options.maxBytes) {
      return Promise.reject(new InvalidArgument(`${path} is ${size} bytes, ${this.Name} takes at most ${this.Options.maxBytes}`));
    }
    return super.doWrite(path, data, encoding);
  }
}
```

Override `resolve()` to read more options, and call `super.resolve()` first: the backend is set there. Override `dispose()` for what the wrapper starts itself, as `fsTemp` stops its cleanup strategy.

## Capabilities: `ReadOnly` and `ScopedPaths`

Every provider answers two getters, both `false` on the `fs` base class:

| Getter | `true` means | Who reads it |
| --- | --- | --- |
| `ReadOnly` | Every write through this provider is refused. | Guards that refuse a write before any IO. |
| `ScopedPaths` | One path names a different file per unit of work, as a tenant's view does. | Stores keyed by provider name and path, such as a file ACL, which must refuse such a provider. |

A wrapper answers its backend's, so a wrapper on a scoped provider is scoped too, at any depth. A subclass that sets its own overrides the getter:

```ts
public override get ReadOnly(): boolean {
  return true;
}
```

## `fsReadOnly`

A wrapper that reads from its backend and refuses every write. Use it to hand code a provider it may read but never change: an archive, a shared template folder, imported data.

```ts
// config
{ service: 'fsNative', name: 'archive-disk', basePath: './data/archive' },
{ service: 'fsReadOnly', name: 'archive', provider: 'archive-disk' }
```

`ReadOnly` is `true`. Reads, `exists`, `stat`, `list`, `hash`, `metadata`, `download` and `signedUrl` go to the backend. A refused action throws `InvalidOperation` with the message `fs <name> is read-only: <action> refused`, and the backend is left as it was:

| Action | Refused |
| --- | --- |
| `write`, `append`, `writeStream`, `upload`, `mkdir`, `rm`, `rename` | always |
| `move` | always: the source is deleted, also when the destination is another provider |
| `copy` | when the destination is the read-only provider itself (no `dstFs`, or the provider passed as `dstFs`) |
| `zip`, `unzip` | when the destination is the read-only provider itself; the default destination is the provider |
| `copy`, `move`, `zip`, `unzip` of **another** provider into it | always |

What still works:

- Copy, zip and unzip **out**: `getFs('archive').copy('a.pdf', 'a.pdf', getFs('documents'))`, `getFs('archive').zip('2024', getFs('documents'), '2024.zip')`, `getFs('archive').unzip('2024.zip', '2024', getFs('documents'))`.
- The backend by its own name: `getFs('archive-disk')` stays writable. Name only the read-only provider in the code that must not write.

### `ReadOnlyFsGuard`

The package registers `ReadOnlyFsGuard`, a [middleware](07-middlewares.md) of order `-900`. It is enabled when an action touches a provider whose `ReadOnly` is `true`, and refuses, before any IO and before every middleware of a higher order, an action with a target on such a provider whose access holds `write` or `delete`. It throws the same `InvalidOperation`, named after the action.

The guard is needed besides the hooks: another provider's `zip` and `unzip` write to the destination through its `resolvePath()`, past every hook of the destination. The hooks of `fsReadOnly` still refuse its own writes when no middleware runs, such as a call made inside another action.

Limit: no middleware runs for a call made inside another action (a provider hook calling another provider). Such a `zip` or `unzip` of another provider into the read-only provider is not refused: it writes through `resolvePath()`, which the wrapper forwards to the backend. Only a top-level call is refused.

The guard reads `ReadOnly`, not the class: any provider that answers `true` is guarded, and a wrapper on top of a read-only provider answers its backend's, so it is read-only too.

## Important behaviour

- Middlewares see the wrapper: `ctx.fs` is the wrapper, its name and the application's path. The backend's action runs inside the wrapper's action and is neither checked nor recorded again.
- The backend stays published under its own name: `getFs('documents-disk')` reaches the files without the wrapper's rules.
- A wrapper never disposes its backend: the backend is a provider of its own and is disposed as one.
- A wrapper can sit on a wrapper. `fsService` orders a chain of any depth.
- `zip()` and `unzip()` default their destination to the wrapper, not the backend, so `IZipResult.fs` names the wrapper.
- `signedUrl()` asks the backend, which throws `MethodNotImplemented` when it has no `doSignedUrl`.

## Related

- [Custom providers](06-custom-providers.md): the contract every provider implements.
- [Temp file system](04-temp-file-system.md): `fsTemp`, the wrapper shipped with the package.
- [Middlewares](07-middlewares.md): rules that run around every action.
- [Files per tenant](../tenancy/09-files-per-tenant.md): `fsTenant` of `@spinajs/tenancy/fs`, a wrapper that keeps each tenant's files under a prefix of its backend.
