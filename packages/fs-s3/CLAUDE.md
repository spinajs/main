# @spinajs/fs-s3

For editing this package. Behaviour and API: [docs/fs-s3/README.md](../../docs/fs-s3/README.md). The provider contract
is in [packages/fs/CLAUDE.md](../fs/CLAUDE.md). A mistake here deletes or overwrites objects that nobody can restore.

## Test

From `packages/fs-s3`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs.

- Tests on `test/fake-s3.ts` need no server, for example `fs-s3.move-same-object.test.ts`. Tests on
  `test/backends.ts` need LocalStack and **skip** without it, so a green run can have tested nothing: read the number
  of pending tests, or set `FS_S3_LOCALSTACK=required`.
- Start LocalStack from the repository root: `docker compose -f packages/fs-s3/test/docker-compose.yml up -d localstack`.
  The image stays at 3.8.1, because newer ones exit without `LOCALSTACK_AUTH_TOKEN`. `FS_S3_TEST_ENDPOINT` points the
  tests at another LocalStack (default `http://localhost:4566`); an endpoint without `/_localstack/health` counts as absent.
- LocalStack lets two concurrent exclusive multipart writes of one key both succeed. The test for that case skips unless
  `FS_S3_ATOMIC_ENDPOINT` (with `FS_S3_ATOMIC_ACCESS_KEY`, `FS_S3_ATOMIC_SECRET_KEY`, `FS_S3_ATOMIC_REGION`) names an S3
  that refuses the second write, such as AWS or MinIO.

## Invariants

- **Every upload that can be exclusive ends in `finishUpload`.** It aborts a refused multipart upload, which
  lib-storage leaves stored, and turns the refusal into `ResourceDuplicated`. `exclusive` is `IfNoneMatch: '*'`, never
  a check before the write.
- **`doWriteStream` emits `'close'` itself**, after the object is stored. Its `PassThrough` needs `emitClose: false`
  and `autoDestroy: false`: lib-storage destroys an auto-destroying body, and a later refusal could not reach the
  caller.
- **`move` deletes with `deleteKey`, never `rm`.** `rm` also removes every key under `<path>/`, which `copy` did not
  copy.
- **`doMove` reads the ETag before the copy** and deletes with `If-Match`, so a version written meanwhile stays.
- **`copy` and `move` refuse the same object** (`path === dest`, `isSameObject`). Compatible stores accept a copy onto
  itself, and the move would then delete the only copy.
- **`doRm('')` throws** before it lists keys: the empty prefix is the whole bucket.
- **`srcPath` of `doUpload` is a local file.** Hash it with `super.doHash`; `this.hash` reads a key of the bucket.
- **`doHash` trusts the `hash` metadata.** Code that stores content writes the SHA-256 of the stored bytes, or leaves
  `hash` out as `doWriteStream` does.
- **A field added to the `Metadata` of `doUpload` goes into `FILE_INFO_FIELDS` too**, or `doMetadata` returns it
  lower-case and as a string. S3 allows 2 KB of user metadata in total.
- **`setMetadata` repeats every content header**: `MetadataDirective: 'REPLACE'` drops the ones not given.
- **`getMetadata` and `setMetadata` are public actions of this class**: keep them in `runAction`, or they skip the
  middlewares and `authz-fs`.

## Where a change reaches further

- `isDir` is `false` for every key, so `authz-fs` asks `hasEntries` to find the ACL rows under a removed prefix. Keep
  `doHasEntries` without a delimiter.
- Applications subclass `fsS3` ([05-custom-s3-provider](../../docs/fs-s3/05-custom-s3-provider.md)): `S3`, `TempFs`,
  `AwsConfig`, `FileInfo` and `Signer` are API.
