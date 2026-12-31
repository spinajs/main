---
"@spinajs/configuration-common": minor
"@spinajs/configuration": minor
"@spinajs/configuration-db-source": minor
---

`configuration_db_source.fileWins` lists paths at which a config file of the application beats the row of the `configuration` table. A listed path that no file sets still takes its row. The load, the watch poll and the sync of a late `@Config` registration follow it. Default: an empty list, so nothing changes.

`Configuration.isSetByFile(path)` tells whether a config file of the application sets a path, also when a later source, `set()` or `merge()` replaced the value.
