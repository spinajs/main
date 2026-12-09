# Share a file with a time-limited link

Hand a browser a URL that downloads one file until a set time, without credentials and without making the storage public. `signedUrl()` asks the provider for the link, and a middleware can cap how long any link may live.

## When to use

- Users download invoices, exports or media straight from storage, not through your server.
- A link sent by email must stop working after a few days.
- You want one rule for the longest link any code may create.

## What you need

- Packages: `@spinajs/fs`, `@spinajs/di`, `luxon`
- A provider that creates signed URLs: `fsS3` from `@spinajs/fs-s3` with a `signer` in its entry (see [Signed URLs](../../fs-s3/04-signed-urls.md)), or your own subclass of `fsNative` (see the [Variations](#variations)). `fsNative` and `fsTemp` alone throw `MethodNotImplemented`.

```ts
// config, with @spinajs/fs-s3 imported
{ service: 'fsS3', name: 'invoices', bucket: 'acme-invoices', signer: { service: 'S3UrlSigner' } }
```

## Steps

1. Call `signedUrl(path, { until })` on the provider. `until` is a luxon `DateTime`; without it the provider's default applies (15 minutes for `S3UrlSigner`). `getSignedUrl(path, until?)` is the same call.

```ts sample
import { FileSystem, fs } from '@spinajs/fs';
import { DateTime } from 'luxon';

export class InvoiceLinks {
  @FileSystem('invoices')
  protected Invoices: fs;

  public forEmail(invoiceNumber: string): Promise<string> {
    return this.Invoices.signedUrl(`2026/${invoiceNumber}.pdf`, { until: DateTime.now().plus({ days: 7 }) });
  }

  public forDownloadButton(invoiceNumber: string): Promise<string> {
    return this.Invoices.getSignedUrl(`2026/${invoiceNumber}.pdf`, DateTime.now().plus({ minutes: 5 }));
  }
}
```

2. Cap every link with a middleware. `signedUrl` runs as an action with a `share` target, and its options are `ctx.args[0]`: replace them in `before`.

```ts sample
import { Injectable } from '@spinajs/di';
import { FsActionContext, FsMiddleware } from '@spinajs/fs';
import { DateTime } from 'luxon';

type SignedUrlOptions = { until?: DateTime; disposition?: string };

@Injectable(FsMiddleware)
export class SignedUrlLifetimeCap extends FsMiddleware {
  public async before(ctx: FsActionContext): Promise<void> {
    if (ctx.action !== 'signedUrl') {
      return;
    }

    const options = (ctx.args[0] ?? {}) as SignedUrlOptions;
    const latest = DateTime.now().plus({ days: 7 });
    if (!options.until || options.until.toMillis() > latest.toMillis()) {
      ctx.args[0] = { ...options, until: latest };
    }
  }
}
```

## How it works

1. `signedUrl(path, opts)` normalises the path and builds one target with access `share`.
2. The middlewares run `before` in `order`. `getSignedUrl()` arrives as action `'signedUrl'` too, so one check covers both.
3. When no `before` threw, the provider's protected `doSignedUrl(path, opts)` runs with the possibly replaced options. A provider without it throws `MethodNotImplemented`.
4. `fsS3` checks that the object exists (one `HeadObject`) and asks its signer for the URL.

See [Middlewares](../07-middlewares.md#fsactioncontext) and [Signed URLs](../../fs-s3/04-signed-urls.md).

## Variations

- **Links on local disk.** Subclass `fsNative`, implement `doSignedUrl()`, register the class with `@Injectable('fs')` and `@PerInstanceCheck()` and name it in `service`. The URL then points at a route of yours that checks the signature and serves the file. A full example with an HMAC signature is in [Extending `fsNative`](../03-local-provider.md#extending-fsnative).

```ts
@Injectable('fs')
@PerInstanceCheck()
export class PublicLocalFs extends fsNative<IPublicFsOptions> {
  protected async doSignedUrl(path: string, opts?: { until?: DateTime; disposition?: string }): Promise<string> {
    // sign path + expiry, return a URL of your download route
  }
}
```

- **Who may share.** `@spinajs/authz-fs` checks the `share` access like any other. See [Checks on file actions](../../authz-fs/02-checks-on-file-actions.md).
- **Refuse instead of cap.** Throw in `before` when `until` is too far away; the caller gets your error and no link is created.

## Pitfalls

- **Links on `fsNative` or `fsTemp`** throw `MethodNotImplemented` after the middlewares passed. A wrapper such as `fsTemp` asks its backend.
- **A signed URL is a bearer token.** Anyone holding it can download until it expires. Keep `until` short for links shown in a page.
- **One `HeadObject` per link on S3.** Creating hundreds of links in a loop costs hundreds of requests.
- **No `until` means the signer's default**, not "forever": 15 minutes for `S3UrlSigner`, one hour for `CloudFrontUrlSigner`. The cap above sets an explicit `until` on every link.

## See also

- [Signed URLs in `@spinajs/fs-s3`](../../fs-s3/04-signed-urls.md)
- [Local provider](../03-local-provider.md#extending-fsnative)
- [Audit and refuse file actions with a middleware](04-middleware.md)
