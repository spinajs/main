---
"@spinajs/client": patch
---

`client.zod.ts`, `client.mocks.ts` and `client.msw.ts` check that they belong to the same manifest as `client.ts` with one type-only line, `void ('…' satisfies typeof manifestHash);`, as the other generated files do, instead of a `_hash` constant. A file from another manifest still fails `tsc`. Run `spinajs generate:client`: `--check` reports the three files as stale until then.
