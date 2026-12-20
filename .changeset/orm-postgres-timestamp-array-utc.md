---
"@spinajs/orm-postgres": patch
---

The elements of a `timestamp[]` and a `date[]` are parsed as UTC, as the scalar `timestamp` and `date` are. They were parsed by pg-types in the process zone, so off UTC a value read back shifted by the zone offset. PGlite (`@spinajs/orm-pglite`) uses the same parsers and is fixed with it.
