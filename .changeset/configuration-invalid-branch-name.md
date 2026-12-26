---
"@spinajs/configuration": patch
"@spinajs/configuration-common": patch
---

A `ConfigurationBranchResolver` that answers an invalid branch name (`region:EU`) makes the read throw `InvalidArgument` naming the resolver and the value. The name was ignored without a trace and the read got the shared values. A resolver returns `undefined` for no branch.
