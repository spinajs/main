---
"@spinajs/compliance": minor
---

Control map, evidence writer and `spinajs compliance:evidence`. `CONTROL_MAP` names the SOC 2, GDPR and ISO 27001 controls each section is evidence for. `writeEvidence(bundle, dir)` writes one JSON file per section, `README.md` with the controls and gaps table and `index.json` with the window, the hashes, the SHA-256 of every file and the notes. `spinajs compliance:evidence --from <date> --to <date> --out <dir> [--manifest <path>]` collects and writes the bundle, with `--tenant <id>` for one tenant's evidence or `--all-tenants <reason>` for every tenant's (one of them is required in a tenancy app); the directory must be missing or empty. `@spinajs/cli` is an optional peer.
