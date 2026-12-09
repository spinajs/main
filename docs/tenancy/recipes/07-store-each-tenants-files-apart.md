# Store each tenant's files apart

Uploads, exports and logos of one tenant must never be readable by another. The `fsTenant` file provider of `@spinajs/tenancy/fs` puts each tenant's files under its own folder of a shared backend, or on a provider of its own, and the application keeps writing plain paths like `logo.png`.

## When to use

- Tenants share one disk or bucket, and a path must name a different file in each tenant.
- A large or regulated tenant needs its own disk or bucket while the others share one.
- Code that runs without a tenant must fail loudly instead of writing to a shared folder.

## What you need

- Packages: `@spinajs/tenancy`, `@spinajs/fs`
- The import `@spinajs/tenancy/fs`, which registers the `fsTenant` provider class and the `TenantFsGuard` middleware.
- An `fs.providers` entry with `service: 'fsTenant'`. There are no `tenancy.*` keys for files. See [Providers and configuration](../../fs/01-providers-and-configuration.md).

## Steps

1. Import `@spinajs/tenancy/fs` in the app entry.
2. Configure a backend provider (here `uploads-shared`) and a tenant provider on top of it (`uploads`, with `provider: 'uploads-shared'`).
3. Optionally give a tenant a provider of its own with `dedicated: { <tenantId>: <providerName> }`.
4. Read and write through the tenant provider's name, inside a tenant scope.

```ts sample
import '@spinajs/tenancy/fs';
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { getFs } from '@spinajs/fs';
import { TenantRequired, runInTenant } from '@spinajs/tenancy';

export class FilesConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      fs: {
        defaultProvider: 'files',
        providers: [
          // The app's own files: above the tenants' folders, never inside them.
          { service: 'fsNative', name: 'files', basePath: '/data' },
          { service: 'fsNative', name: 'uploads-shared', basePath: '/data/uploads' },
          { service: 'fsNative', name: 'bigcorp-files', basePath: '/data/bigcorp' },
          { service: 'fsTenant', name: 'uploads', provider: 'uploads-shared', dedicated: { bigcorp: 'bigcorp-files' } },
        ],
      },
      tenancy: { tenants: [{ id: 'acme' }, { id: 'bigcorp' }] },
    };
  }
}

DI.register(FilesConfiguration).as(Configuration);

export async function saveLogo(tenant: string, data: Buffer): Promise<void> {
  // acme: /data/uploads/tenants/acme/logo.png, bigcorp: /data/bigcorp/logo.png
  await runInTenant(tenant, () => getFs('uploads').write('logo.png', data));
}

export async function readLogo(tenant: string): Promise<string | Buffer> {
  return runInTenant(tenant, () => getFs('uploads').read('logo.png'));
}

export async function writeWithoutTenant(data: Buffer): Promise<void> {
  try {
    await getFs('uploads').write('logo.png', data);
  } catch (err) {
    if (err instanceof TenantRequired) console.log('the tenant provider needs a tenant scope');
  }
}
```

## How it works

- `fsTenant` reads the tenant on every action, not when the provider is looked up, so one `getFs('uploads')` serves every tenant. With no tenant scope, or across all tenants, every action throws `TenantRequired`.
- A path is mapped to `<prefix><path>` on the backend (default prefix `tenants/${tenant}/`), or to the same path on the tenant's dedicated provider. A path that climbs out (`../globex/x`), or an absolute path, cannot leave the tenant's folder.
- Inside a tenant, `TenantFsGuard` refuses with `InvalidOperation` any action that reaches tenants' files another way: the backend or a dedicated provider by its own name, or a path of another provider that leads into a tenant's folder. Outside a tenant scope every provider stays reachable, which is the operator path for backups and migrations.
- At boot, every tenant provider checks `fs.providers` and refuses (`InvalidOption`) layouts where tenants would share storage: two tenant providers on one backend, a dedicated provider inside a backend's directory, a dedicated provider shared by two tenants, and others.

Full detail, including every refused layout: [Files per tenant](../09-files-per-tenant.md).

## Variations

- **Another folder layout.** Set `prefix` on the entry, holding `${tenant}` exactly once and relative, for example `prefix: 'customers/${tenant}/files/'`.
- **Visit every tenant's files.** A job that cleans up each tenant's exports runs through [`forEachTenant`](04-run-a-job-for-every-tenant.md), which enters each tenant in turn.
- **Move existing files in.** Files already on the backend are not moved for you. Move them outside any tenant scope, through the backend by its own name, to `tenants/<id>/<path>` before the tenant provider serves them.

## Pitfalls

- **Forgetting the import.** An entry with `service: 'fsTenant'` fails the boot with `ResolveException` (`Type fsTenant not registered`) until `@spinajs/tenancy/fs` is imported.
- **Framework code on a tenant provider.** `@spinajs/upload` (`upload.fs.temp`, `upload.fs.files`), email templates, log targets and temporary file systems use their provider with no tenant scope. Naming a tenant provider there fails the boot; point them at a provider that holds no tenant's files.
- **File ACLs on a tenant provider.** The ACLs of `@spinajs/authz-fs` have no tenant, so a tenant provider with `authz.fs.<name>.mode` `audit` or `enforce` fails the boot. Keep ACL-guarded files on another provider, with the tenant id in the path.
- **Configuring per-tenant storage in tenant settings.** `fs` is a closed root for [configuration overrides](06-give-tenants-their-own-settings.md). Per-tenant storage is the `dedicated` option.
- **Shared temporary copies.** S3 and FTP backends download into a local temporary provider that every tenant shares. Never return a `download()` path to a client, and remove the copy when done.

## See also

- [Files per tenant](../09-files-per-tenant.md)
- [Wrapping providers](../../fs/13-wrapping-providers.md)
- [Run work inside a tenant](01-run-work-in-a-tenant.md)
