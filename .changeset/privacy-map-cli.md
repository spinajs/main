---
"@spinajs/privacy": minor
---

Two more CLI commands. `spinajs privacy:map [--format md|json] [-m <manifest>] [-o <file>]` prints the personal data map of `app.manifest.json` (`dataMapMarkdown(dataMap(manifest))` by default, the `DataMap` object with `--format json`). `privacy:forget-audit --report <file>` replays the report a failed `privacy:erase` printed on stderr through `forgetAudit(report)`, in the scope the erasure ran in. It reads the last JSON line of the file, so log lines before it are skipped, and refuses a file that holds no erasure report, a dry-run report, and one in which the subject was not erased.
