# Connect a bucket, with a local S3 store for development

Store files in an AWS S3 bucket in production and in LocalStack or MinIO on a developer's machine, with the same code. The bucket, region and endpoint live in config files per environment; services ask for a provider by name and never see which store is behind it.

## When to use

- Production keeps files in S3, and developers should not need an AWS account to run the app.
- Integration tests need a real S3 API, not a mock.
- Production must refuse to start when its bucket is missing or not reachable.

## What you need

- Packages: `@spinajs/fs`, `@spinajs/fs-s3`, `@spinajs/configuration`, `@spinajs/di`
- Config files per environment: see [Use different values per environment](../../configuration/recipes/02-values-per-environment.md).
- `fsService` resolved once during boot: see [Store files by purpose with named providers](../../fs/recipes/01-named-providers.md).
- For development: Docker, for a LocalStack or MinIO container.

## Steps

1. Import `@spinajs/fs-s3` once in your entry file, before `fsService` resolves. The import registers `fsS3` as a provider class and ships the `fs-temp-s3` local temp filesystem it downloads into.
2. Describe production in the shared config file. `fs.s3.config` goes to the AWS SDK `S3Client` as it is. Leave `credentials` out: the SDK then takes them from its default chain (`AWS_*` environment variables, `AWS_PROFILE`, an instance or task role). `createBucketIfNotExists: false` makes a missing bucket stop the boot instead of creating one.

```js title="config/fs.js"
export default {
  fs: {
    defaultProvider: 'contracts',
    s3: {
      config: { region: 'eu-central-1' },
    },
    providers: [{ service: 'fsS3', name: 'contracts', bucket: '<contracts-bucket>', createBucketIfNotExists: false }],
  },
};
```

3. Override it for development. `fs.s3.config` merges deeply, so the file names only what changes: the local endpoint, path-style addressing and the store's test keys. The provider entry with the same `name` replaces the shared one; without `createBucketIfNotExists` the provider creates its bucket at the first start.

```js title="config/fs.dev.js"
export default {
  fs: {
    s3: {
      config: {
        region: 'us-east-1',
        endpoint: 'http://localhost:4566',
        forcePathStyle: true,
        credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
      },
    },
    providers: [{ service: 'fsS3', name: 'contracts', bucket: 'contracts-dev' }],
  },
};
```

4. Start the local store. The package's own tests run against this image; newer LocalStack images exit without an auth token.

```yaml title="docker-compose.yml"
services:
  localstack:
    image: localstack/localstack:3.8.1
    ports:
      - '4566:4566'
    environment:
      - SERVICES=s3
```

5. Write the service against the provider name. Nothing in it knows about S3, LocalStack or regions.

```ts sample
import '@spinajs/fs-s3';
import { Injectable } from '@spinajs/di';
import { FileSystem, fs } from '@spinajs/fs';

@Injectable()
export class ContractArchive {
  @FileSystem('contracts')
  protected Contracts: fs;

  public async store(customerId: number, contractNo: string, pdf: Uint8Array): Promise<string> {
    const key = `customers/${customerId}/${contractNo}.pdf`;
    await this.Contracts.write(key, pdf);
    return key;
  }

  public async load(key: string): Promise<Buffer | null> {
    return (await this.Contracts.exists(key)) ? ((await this.Contracts.read(key)) as Buffer) : null;
  }

  public forCustomer(customerId: number): Promise<string[]> {
    return this.Contracts.list(`customers/${customerId}`);
  }
}
```

6. Run with the environment: `APP_ENV=dev`, or no environment at all, loads `fs.dev.js`; `APP_ENV=prod` loads only the shared file.

## How it works

1. The configuration loads `config/fs.js`, then `config/fs.dev.js` in development. Objects merge deeply, so `fs.s3.config.region` from the dev file replaces the shared one and the rest stays.
2. `fs.providers` is a composed array: entries from both files are kept, and `fsService` collapses them by `name`, the last one winning. The dev `contracts` entry replaces the shared one whole, so it must list every key it needs.
3. `fsS3.resolve()` creates an `S3Client` from `fs.s3.config` and sends `HeadBucket`. A missing bucket is created, or, with `createBucketIfNotExists: false`, throws `IOFail`. Any other error (403, no network) is rethrown. Either way `fsService.resolve()` rejects and the app does not start.
4. When it creates a bucket outside `us-east-1`, `fsS3` sends the client region as `LocationConstraint`.
5. `list('customers/7')` asks for the keys directly under `customers/7/`; S3 has no directories, so `mkdir()` is a no-op and `isDir()` is always `false`.

See [S3 file provider](../01-s3-file-provider.md) for every operation and [Config files](../../configuration/03-config-files.md) for the merge rules.

## Variations

- **MinIO instead of LocalStack.** Point `endpoint` at MinIO's S3 port (`http://localhost:9000` by default), keep `forcePathStyle: true` and use the MinIO user and password as `accessKeyId` and `secretAccessKey`.
- **A hosted S3-compatible store.** Set its `endpoint` and `region` in `fs.s3.config` and `createBucketIfNotExists: false`: create buckets with the store's own tools.
- **Static keys from AWS Secrets Manager.** Write `'aws-secrets://prod/files#accessKeyId'` as the value and import `@spinajs/configuration-aws-secretmanager-protocol`: see [Load secrets and settings from AWS](../../configuration-aws-secretmanager-protocol/recipes/01-load-secrets-and-settings.md).
- **A bucket in another account or region.** `fs.s3.config` is shared by every `fsS3` provider. Give that provider its own client settings with a small subclass: [Extending the S3 provider](../05-custom-s3-provider.md#s3-provider-credentials-per-provider).
- **Integration tests.** Boot against the LocalStack container and call `dispose()` on each S3 provider in `after()`, or Mocha keeps running on the open sockets.

## Pitfalls

- **No environment set on a server.** Without `--env`, `APP_ENV` and `NODE_ENV` the environment is development: the server loads `fs.dev.js` and talks to `localhost:4566`. Set `APP_ENV=prod` in production.
- **`forcePathStyle` left out locally.** The SDK then puts the bucket in the host name (`contracts-dev.localhost`), which a local store does not answer.
- **Keys in committed files.** Only the local store's test keys belong in `fs.dev.js`. Production keys come from the SDK chain or a secrets protocol.
- **The dev entry is partial.** It replaces the shared entry; a key you leave out (`signer`, `createBucketIfNotExists`) is gone in development.
- **LocalStack is not AWS.** It does not enforce two concurrent exclusive writes of one key. Test `exclusive` against AWS or MinIO when it matters.
- **`rm()` removes a prefix.** `rm('customers/7')` deletes that key and every key under `customers/7/`.

## See also

- [S3 file provider](../01-s3-file-provider.md)
- [Temporary files](../02-temporary-files.md)
- [Store files by purpose with named providers](../../fs/recipes/01-named-providers.md)
- [Use different values per environment](../../configuration/recipes/02-values-per-environment.md)
