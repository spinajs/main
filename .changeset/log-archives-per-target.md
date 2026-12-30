---
'@spinajs/log': patch
---

File targets that share an archive folder each keep their own archives. `CountLogRetentionStrategy`, `AgeLogRetentionStrategy` and `listArchives()` now look only at the archives of the target's own log file, so the rotation of `errors.log` no longer deletes the archives of `audit.ndjson` in the same folder.

Archive names do not change, and archives that are already on disk stay in use. What to check after the upgrade:

- `maxArchiveFiles` counts per log file, so a shared folder can hold more files than before.
- Archives of a log file that no target writes any more, for example after a change of `path`, are no longer deleted. Remove them by hand.
- A subclass of `LogArchiveService` or `FileTarget` that gives archives or the active file another name than `path` no longer gets those archives from `listArchives()`. Keep the form `archived_<name>_<seq><ext>`.
- Targets whose file names match each other through a date placeholder still share archives, for example `${logger}_${date:yyyy_MM_dd}.log` in the targets `Orders` and `Orders_audit`. Give each its own `archivePath`.
