---
"@spinajs/tenancy": patch
---

`spinajs tenant:delete` removes the tenant's files. It reported `deleted` and left them all, because nothing had started the file systems. `spinajs tenant:export` works for the same reason; it always failed. Files of tenants deleted from the CLI before are still there: see "Files left by an earlier deletion" in `docs/tenancy-orm/09-admin-cli.md`.

Both commands now stop when one provider of `fs.providers` cannot start, for example `fsS3` when the CLI does not import `@spinajs/fs-s3`. The tenant then stays `deleting`. Import the package in the file that imports your bridges and run the command again.
