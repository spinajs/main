---
"@spinajs/cli": minor
---

`manifest:diff` compares the policy IRs of both manifests when `@spinajs/authz-verify` is installed. The report gains an `authz permissions` table: one row per holder x permission cell that changed, with the verdict and, for a widening, a counterexample. The report says so instead when:

- one side has no IR;
- the package is not installed;
- the policies differ outside the cells.

`--fail-on widening` is a second level. It fails on everything `--fail-on breaking` fails on, and also on:

- a holder that gains a permission;
- a widening that is not decided;
- an entry point whose access changes other than by a pure strengthening;
- a missing verifier;
- a policy change outside the matrix.

`--fail-on breaking` now also fails on a holder that loses a permission and on a head manifest that lost the policy IR its base had, so a pipeline that passed before can fail. `authz:verify` loads `@spinajs/authz-verify` through the same loader and keeps its output and exit codes.
