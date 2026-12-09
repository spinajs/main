---
"@spinajs/authz-ir": minor
"@spinajs/authz-orm": patch
"@spinajs/authz-fs": minor
---

File and directory refs have parents in the policy IR. `@spinajs/authz-fs` registers `FsIRFragmentSource` (`fsToIR()`): a file's or a directory's `parent` is its directory or the filesystem root (`ancestor` via `fs`, `FS_ANCESTRY`), a filesystem's is `$global`, as `fsAncestors` walks them. `IRFragmentSource` of `@spinajs/authz-ir` is the DI token of fragments no model contributes; `compileDomainPolicy` merges every registered one. A role held at a directory or a filesystem now reaches the files under it in the reference evaluator, `authz:verify` and decision replay, as it does in the engine, so `authz:verify` no longer proves `separated` or `isolated` statements over fs types that grants at two levels of the chain break. The policy IR and `policyHash` of every policy compiled in a process that imports `@spinajs/authz-fs` change; the next boot records a new policy version, and `authz:compile --check` reports `authz.ir.json` stale until it is compiled again.
