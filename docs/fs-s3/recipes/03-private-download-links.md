# Serve private files through S3 presigned or CloudFront links

Keep the bucket private and give each browser a link that works until a set time: an S3 presigned URL for documents, a CloudFront signed URL for media served at volume. The signer is chosen per provider in config; code calls `signedUrl()` either way.

## When to use

- Users download invoices or exports straight from S3, not through your server.
- Videos or large media go through a CloudFront distribution in front of a private bucket.
- Downloads should save under a readable file name instead of opening in the browser.

## What you need

- Packages: `@spinajs/fs`, `@spinajs/fs-s3`, `@spinajs/di`, `luxon`
- An S3 provider: see [Connect a bucket, with a local S3 store for development](01-bucket-and-local-s3.md).
- For CloudFront: a distribution that serves the bucket, a public key in its trusted key group, and the matching RSA private key.
- How to call `signedUrl()` and cap link lifetimes for every caller is in [Share a file with a time-limited link](../../fs/recipes/07-signed-links.md); this recipe covers the S3 side.

## Steps

1. Pick a signer per provider with `signer.service`:

   | Signer | URL | Default lifetime | Needs |
   | --- | --- | --- | --- |
   | `S3UrlSigner` | S3 presigned `GetObject` URL | 15 minutes, at most 7 days | the provider's own client |
   | `CloudFrontUrlSigner` | `${domain}/${key}` with a canned policy | 1 hour | `domain`, `publicKeyId`, `privateKey` |

2. Add the signer to the provider entries. Keep the CloudFront key out of the file: here `aws-secrets://` reads it from AWS Secrets Manager when the configuration loads ([Load secrets and settings from AWS](../../configuration-aws-secretmanager-protocol/recipes/01-load-secrets-and-settings.md)).

```js title="config/fs.js"
export default {
  fs: {
    providers: [
      {
        service: 'fsS3',
        name: 'invoices',
        bucket: '<invoices-bucket>',
        createBucketIfNotExists: false,
        signer: { service: 'InvoiceDownloadSigner' },
      },
      {
        service: 'fsS3',
        name: 'videos',
        bucket: '<videos-bucket>',
        createBucketIfNotExists: false,
        signer: {
          service: 'CloudFrontUrlSigner',
          domain: 'https://<distribution-domain>',
          publicKeyId: 'aws-secrets://prod/cdn-signing#publicKeyId',
          privateKey: 'aws-secrets://prod/cdn-signing#privateKey',
        },
      },
    ],
  },
};
```

3. Write the invoice signer. `signedUrl()` accepts a `disposition`, but the shipped signers do not apply it, so a subclass of `S3BucketSigner` asks S3 for the `Content-Disposition` and `Content-Type` headers in the presigned request itself. Keep `@NewInstance()`: each provider gets its own signer with its own bucket and client.

```ts sample
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, NewInstance } from '@spinajs/di';
import { S3BucketSigner } from '@spinajs/fs-s3';
import { DateTime } from 'luxon';
import { basename } from 'path';

@Injectable()
@NewInstance()
export class InvoiceDownloadSigner extends S3BucketSigner {
  public async sign(path: string, until?: DateTime): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.options.bucket,
      Key: path,
      ResponseContentDisposition: `attachment; filename="invoice-${basename(path)}"`,
      ResponseContentType: 'application/pdf',
    });

    return getSignedUrl(this.options.s3Client, command, { expiresIn: this.getExpiresInSeconds(until) });
  }
}
```

4. Import the signer's module before `fsService` resolves, so its name is registered when the provider looks it up.
5. Ask for links. The code is the same for both signers; only the lifetime fits the use.

```ts sample
import '@spinajs/fs-s3';
import { FileSystem, fs } from '@spinajs/fs';
import { Injectable } from '@spinajs/di';
import { DateTime } from 'luxon';

@Injectable()
export class DownloadLinks {
  @FileSystem('invoices')
  protected Invoices: fs;

  @FileSystem('videos')
  protected Videos: fs;

  public async invoice(invoiceNo: string) {
    const expiresAt = DateTime.now().plus({ minutes: 10 });
    const url = await this.Invoices.signedUrl(`2026/${invoiceNo}.pdf`, { until: expiresAt });
    return { url, expiresAt: expiresAt.toISO() };
  }

  public playback(videoKey: string, durationSeconds: number): Promise<string> {
    return this.Videos.signedUrl(videoKey, { until: DateTime.now().plus({ seconds: durationSeconds + 15 * 60 }) });
  }
}
```

## How it works

1. At boot, `fsS3.resolve()` calls `DI.resolve(signer.service, [{ ...signer, bucket, s3Client }])`. An unknown name rejects the boot.
2. `signedUrl(key, { until })` runs the file middlewares with a `share` target, then `fsS3` sends one `HeadObject`: a missing object throws `IOFail`.
3. The signer's `sign(key, until)` builds the URL. `S3BucketSigner` presigns locally with the provider's client and credentials; `CloudFrontSigner` signs a policy with the private key. Neither calls AWS.
4. S3 or CloudFront checks the signature and the expiry when the browser opens the link. The response headers asked for in the presigned request (`ResponseContentDisposition`, `ResponseContentType`) are part of what is signed.

See [Signed URLs](../04-signed-urls.md) for the signer contract and more custom signers.

## Variations

- **Default presigned links.** `signer: { service: 'S3UrlSigner' }` needs no code: the browser gets the object with the `Content-Type` it was stored with.
- **One rule for every `S3UrlSigner` provider.** `DI.register(MySigner).as('S3UrlSigner')` before `fsService` resolves replaces the default signer everywhere: [Signed URLs](../04-signed-urls.md#signer-replace-the-default-for-every-provider).
- **Plain CDN URLs for public assets.** A standalone class with `sign(path, until?)` can return unsigned URLs: [Signed URLs](../04-signed-urls.md#signer-public-cdn-without-signing).
- **Who may create links.** `@spinajs/authz-fs` checks the `share` access and caps `until`: [Checks on file actions](../../authz-fs/02-checks-on-file-actions.md).

## Pitfalls

- **One `HeadObject` per link.** A page with 50 thumbnails sends 50 requests before signing. Sign on click, or cache links for their lifetime.
- **No signer on the provider.** `signedUrl()` throws `InvalidOperation` on every call.
- **Presigned URLs from temporary credentials.** A link signed with role or session credentials stops working when they expire, even before `until`.
- **Presigned links in development.** The URL uses the client's `endpoint`, so with LocalStack it points at `localhost:4566` and works only on that machine.
- **CloudFront keys are not URL-encoded.** The signer appends the key to `domain` as is; keys with spaces or `?` give broken links. Keep such keys URL-safe.
- **An `until` in the past** gives a 1-second S3 link or an expired CloudFront link; neither signer throws.
- **A link is a bearer token.** Anyone holding it can download until it expires. Keep lifetimes short for links shown in a page.

## See also

- [Signed URLs](../04-signed-urls.md)
- [Share a file with a time-limited link](../../fs/recipes/07-signed-links.md)
- [Extending the S3 provider](../05-custom-s3-provider.md)
