# Wrapping providers

A wrapping provider keeps no files itself. Every action goes to another provider, its backend, named by the entry's `provider` key. A subclass changes only the hooks it needs: refuse some writes, map paths, add a cleanup schedule. `fsTemp` is one: it adds a [cleanup strategy](05-temp-cleanup-strategies.md) on top of any backend.

`fsWrapper` is the abstract base class of such providers.

## How it works

1. `fsService` creates the backend first: the wrapper entry's `provider` key makes it a dependency, whatever the config order. An entry that names itself, a missing provider or a cycle fails the boot with `ResolveException` before any provider is created.
2. `fsWrapper.resolve()` throws `ResolveException` when `provider` is not set or names the wrapper itself.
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

A wrapper that overrides one hook and leaves the rest to the backend:

```ts sample
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { fsWrapper, IProviderConfiguration } from '@spinajs/fs';

interface IFsSizeLimitedOptions extends IProviderConfiguration {
  maxBytes: number;
}

// config: { service: 'fsSizeLimited', name: 'documents', provider: 'documents-disk', maxBytes: 1048576 }
@Injectable('fs')
@PerInstanceCheck()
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
