---
"@spinajs/fs-s3": patch
---

`fsS3` declares an options schema for its `fs.providers` entry: `bucket` is required, `createBucketIfNotExists` and `conditionalDelete` default to `true`, and `'false'` from an environment variable is read as `false`. Both flags are now required in `IS3Config`: code that builds an `fsS3` itself passes `checkOptions(fsS3, options)`. A `signer` that picks `CloudFrontSigner` without `domain`, `publicKeyId` or `privateKey` now stops the boot with `InvalidConfiguration` instead of failing at the first link, and so does a `signer.service` nothing is registered under, with a `ResolveException`.
