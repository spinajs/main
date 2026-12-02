---
'@spinajs/configuration-common': minor
'@spinajs/configuration': minor
---

Configuration branches: any source gives values of named branches under the root key `$branches`; they are checked at load against the module schemas, and a read inside the branches a `ConfigurationBranchResolver` names answers them laid over the shared tree. New: `ConfigurationBranchResolver`, `BRANCHES_KEY`, `isBranchName`, `Configuration.isBranched`, `activeBranches`, `setBranch` (base default), `FrameworkConfiguration.check` and `checkBranchValues`. Without a `$branches` key in any source nothing changes.
