---
'@spinajs/configuration-db-source': patch
---

`configuration_db_source.table` or `.connection` naming another table or connection than the `DbConfig` model now fails the boot while an option is exposed: those options are written and watched through `DbConfig`, so the source would never load them. An option exposed after the load (a class imported from `system.dirs`) throws from its registration. With nothing exposed the source still reads the other table.
