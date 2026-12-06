---
"@spinajs/cli": minor
"@spinajs/authz-verify": patch
---

`spinajs authz:verify --fail-on bounded` now fails on every assertion that is not proven exactly. Before, it failed on an error and on a holds only up to k (`AZV007`), but passed an assertion that was not decided (`AZV003` "not decided") or had no solver (`AZV090`), so an assertion nobody could check passed the strict gate while one checked up to k failed it. A pipeline that runs `--fail-on bounded` and passes today with undecided assertions now exits 1. An exact holds that only warns (`AZV003` "depends on opaque") still passes. `--fail-on error` and `--fail-on warning` do not change.

`z3-solver` gets 60 seconds per query in the bounded engine. A query it cannot answer in that time is not decided (`AZV003`, `not decided: z3 answered unknown: timeout`) instead of blocking the run until the CI job's own timeout.
