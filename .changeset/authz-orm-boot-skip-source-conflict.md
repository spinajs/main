---
"@spinajs/authz-orm": patch
---

A domain whose models redefine a relation a registered `IRFragmentSource` declares (such as the `parent` of `file` or `dir` that `@spinajs/authz-fs` declares) still boots, but logs an error, stores no policy version, and its decision records carry policyHash 'unknown'. Decision replay then answers `unreplayable` instead of judging them on an IR whose scope chain the engine never walked.
