# Keep parts on local disk and files in a bucket per tenant

Parts are written once and read once, so they belong on fast storage near the app. Finished files belong where you serve them from, often S3. This recipe keeps parts on a local or shared volume and writes each tenant's files to the tenant's own bucket, in a folder per month.

## When to use

- Merged files go to S3 (or another remote provider) while parts stay local.
- Each tenant, customer or region has its own bucket or directory.
- Files need a folder layout of your own instead of `uploads/files`.

## What you need

- Packages: `@spinajs/upload`, `@spinajs/fs`, `@spinajs/fs-s3`, `@spinajs/http`, `@spinajs/validation`
- One `fs` provider for the parts and one per tenant for the files. See [S3 file provider](../../fs-s3/01-s3-file-provider.md).
- A working upload controller; see [Accept large files with resumable uploads](01-resumable-uploads.md).

## Steps

1. Define the providers. The provider names are the ones the controller returns from `fsFor()`.

```ts
// config/fs.ts in your app
import '@spinajs/fs-s3';

export default {
  fs: {
    defaultProvider: 'upload-temp',
    s3: { config: { region: 'eu-central-1' } },
    providers: [
      // with several app nodes this path must be shared storage: any node may run complete
      { service: 'fsNative', name: 'upload-temp', basePath: '/var/lib/app/upload-parts' },
      { service: 'fsS3', name: 'files-acme', bucket: 'acme-files', createBucketIfNotExists: false },
      { service: 'fsS3', name: 'files-globex', bucket: 'globex-files', createBucketIfNotExists: false },
    ],
  },
  upload: {
    // the default providers, for controllers that do not override fsFor()
    fs: { temp: 'upload-temp', files: 'files-acme' },
  },
};
```

2. Override `fsFor()` to pick the tenant's provider and `fileDir()` to pick the folder. Check the tenant in `authorize()`: it runs before `fsFor()`.

```ts sample
import { AuthenticationFailed, Forbidden, ResourceNotFound } from '@spinajs/exceptions';
import { BasePath } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import type { UploadSession } from '@spinajs/upload';
import { UploadController } from '@spinajs/upload/http';
import type { CreateUploadDto, UploadAction, UploadProviders } from '@spinajs/upload/http';

/** Your authentication layer: the signed-in user and the tenants they belong to. */
declare function signedInUser(req: Request): { id: string; tenants: string[] } | undefined;

const tenantOf = (req: Request): string => String(req.params.tenant ?? '');

// POST /tenants/acme/uploads, PUT /tenants/acme/uploads/:upload/parts/:part, ...
@BasePath('tenants/:tenant/uploads')
export class TenantUploadsController extends UploadController {
  private userOf(req: Request) {
    const user = signedInUser(req);
    if (user === undefined) throw new AuthenticationFailed('sign in to upload');
    return user;
  }

  protected async ownerOf(req: Request): Promise<string | null> {
    return this.userOf(req).id;
  }

  protected async authorize(_action: UploadAction, req: Request, session?: UploadSession): Promise<void> {
    const user = this.userOf(req);
    if (!user.tenants.includes(tenantOf(req))) throw new Forbidden('not a member of this tenant');
    if (session && session.owner !== user.id) throw new ResourceNotFound('no such upload');
    if (session && session.metadata.tenant !== tenantOf(req)) throw new ResourceNotFound('no such upload for this tenant');
  }

  protected async metadataFor(req: Request, _dto: CreateUploadDto): Promise<Record<string, unknown>> {
    return { tenant: tenantOf(req) };
  }

  protected async fsFor(req: Request, _dto: CreateUploadDto): Promise<UploadProviders> {
    return { temp: this.UploadOptions.fs.temp, files: `files-${tenantOf(req)}` };
  }

  protected fileDir(session: UploadSession): string {
    return `documents/${session.created_at.toFormat('yyyy/MM')}`;
  }
}
```

A PDF whose session was created on 3 December 2026 at `/tenants/acme/uploads` lands in the bucket `acme-files` under `documents/2026/12/<uuid>.pdf`. `session.file_key` and the `UploadCompleted` event's `FileKey` hold that key, and `files_fs` (`FilesFs` in the event) the provider name.

## How it works

- `create` stores the provider names from `fsFor()` on the session (`temp_fs`, `files_fs`). Every later call of that session uses them, so changing `fsFor()` or `upload.fs.*` never strands an open session.
- A provider name must be defined in `fs.providers`. A default `upload.fs.*` name that is not is refused at boot; a name from `fsFor()` is checked at create and answers `500` `upload.internal`.
- `UploadStorage` uses only `writeStream` (always exclusive), `readStream` and `rm`, and records every object in `upload_blobs` before writing it. Cleanup reads those rows and never lists storage, so any provider works.
- The merged file's key is `<fileDir(session)>/<uuid><ext>`, so two files never share a key. See [Storage providers](../07-storage-providers.md).

## Variations

- **One provider for both.** Point `upload.fs.temp` and `upload.fs.files` at the same provider, for example in development.
- **Switch storage for every controller.** Change `upload.fs.files` in config instead of overriding `fsFor()`. Open sessions keep the provider they were created with.
- **Put the tenant in the key instead of the bucket.** Keep one files provider and return `` `tenants/${session.metadata.tenant}/documents` `` from `fileDir()`.
- **Serve the files.** The upload has no download routes. Read the file with `getFs(session.files_fs).readStream(session.file_key!)` in your own route, or hand out a signed URL; see [Signed URLs](../../fs-s3/04-signed-urls.md).

## Pitfalls

- **Never put the parts under an `fsTemp` with cleanup on.** It removes entries by age, not by activity, and deletes parts of uploads still in progress. The [sweeper](05-clean-up-abandoned-uploads.md) cleans up upload objects.
- **Parts must be on shared storage with several app nodes.** A part written on one node is read by whichever node runs complete.
- **`fileDir()` with a `..` segment** throws `InvalidOption`, answered `500` `upload.internal`. Build it from trusted values, not from the file name.
- **An unchecked tenant in the path** reaches `fsFor()` as a provider name. Refuse unknown tenants in `authorize()`, which runs first.
- **`@spinajs/authz-fs` checks upload writes too.** Keep the upload providers out of its enforcement, or grant the upload's writes, reads and deletes; otherwise uploads fail with `AccessDenied`.
- **Keep `upload.fs.prefix` stable.** The sweeper removes a session's part folder under the current prefix.

## See also

- [Storage providers](../07-storage-providers.md)
- [Extending the controller](../04-extending-the-controller.md)
- [Providers and configuration](../../fs/01-providers-and-configuration.md)
- [S3 file provider](../../fs-s3/01-s3-file-provider.md)
