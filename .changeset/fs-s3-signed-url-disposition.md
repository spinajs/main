---
"@spinajs/fs-s3": minor
---

`signedUrl(path, { disposition })` works with `S3UrlSigner`: the link answers with that `Content-Disposition`, so `attachment; filename="..."` saves the file under a name instead of opening it. The option was ignored. A signer of your own gets it as the third argument of `sign()`. CloudFront signers still ignore it.
