---
"@spinajs/cli": minor
---

From the 3.x merge-up (#933): `CliCommand.execute()` returns `Promise<unknown>`, so a command may resolve with a result for a caller that runs it in-process; the bin ignores the result and still exits with `process.exitCode`.
