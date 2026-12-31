---
"create-spinajs": patch
---

An app created with `--db mysql` logs in to its local MySQL 8 again. `mysql2` 3.26.0 stopped fetching the public key of a server without TLS, so `spinajs migrate-up` failed on a new database. The generated `src/config/db.ts` now allows it for a loopback `DB_HOST` only; for another host add `ssl` to `Options`. An app that already exists needs the same change in its `src/config/db.ts`.
