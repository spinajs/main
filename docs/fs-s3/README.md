# `@spinajs/fs-s3`

An AWS S3 file provider for [`@spinajs/fs`](../fs/README.md). Code that works with an `fs` provider reads and writes S3 objects when you switch the provider name. Uploads store content hashes and file info on the object, and signers make time-limited download links.

## Install

```sh
npm install @spinajs/fs @spinajs/fs-s3
```

## Features

| Feature | What it does |
| --- | --- |
| [S3 provider and file operations](01-s3-file-provider.md) | Connect one bucket as an `fs` provider and see what each file method does on S3 |
| [Temporary files](02-temporary-files.md) | Choose the local folder and cleanup for downloaded copies; a default ships |
| [Object metadata](03-object-metadata.md) | Read stored hashes and file info without a download, and set your own metadata |
| [Signed URLs](04-signed-urls.md) | Give out time-limited links through S3 or CloudFront; needs a `signer` in the config |
| [Extending the S3 provider](05-custom-s3-provider.md) | Write a subclass for separate AWS credentials, upload headers or a check at boot |
| [Recipes](recipes/README.md) | Connect a bucket, run a local S3 store, stream large files and serve private links |

## Quick start

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';
import { FileSystem, fs } from '@spinajs/fs';
import '@spinajs/fs-s3';

export class AppConfiguration extends FrameworkConfiguration {
  protected onLoad() {
    return {
      fs: {
        defaultProvider: 'local',
        s3: {
          config: {
            region: 'eu-central-1',
            credentials: { accessKeyId: process.env.AWS_ACCESS_KEY_ID!, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY! },
          },
        },
        providers: [
          { service: 'fsNative', name: 'local', basePath: './data' },
          { service: 'fsS3', name: 'invoices', bucket: 'acme-invoices', createBucketIfNotExists: false },

          // optional: replaces the shipped temp filesystem fsS3 downloads into
          { service: 'fsNative', name: 'fs-temp-s3-local', basePath: './data/temp-s3' },
          { service: 'fsTemp', name: 'fs-temp-s3', provider: 'fs-temp-s3-local', cleanup: true, cleanupInterval: 3600 * 1000, maxFileAge: 24 * 3600 },
        ],
      },
    };
  }
}

@Injectable()
export class InvoiceArchive {
  @FileSystem('invoices')
  protected Invoices: fs;

  public async store(invoiceNo: string, pdf: Uint8Array) {
    await this.Invoices.write(`2026/${invoiceNo}.pdf`, pdf);
  }

  public async load(invoiceNo: string) {
    return this.Invoices.read(`2026/${invoiceNo}.pdf`);
  }
}
```

## Not in this package

S3 has no directories: `mkdir()` does nothing, `dirExists()` is always `true` and `isDir()` always `false`. S3 has no local paths either: `tmppath()` throws `MethodNotImplemented`, `resolvePath()` does so for a relative path, and `unzip()` cannot extract into a bucket.

## Related packages

- [`@spinajs/fs`](../fs/README.md): the `fs` abstraction, `fsService` that creates providers, `fsTemp`, `FileInfoService` and `FsMiddleware`.
- [`@spinajs/configuration`](../configuration/README.md): supplies `fs.s3.config` and the provider list.
- [`@spinajs/di`](../di/README.md): registers `fsS3` and resolves the signer named in configuration.
- [`@spinajs/fs-ftp`](../fs-ftp/README.md) and [`@spinajs/fs-onedrive`](../fs-onedrive/README.md): other remote providers behind the same `fs` API.
