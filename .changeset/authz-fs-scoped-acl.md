---
'@spinajs/authz-fs': minor
---

The file ACL of a provider whose paths are per scope (`fs.ScopedPaths`, such as a tenant provider) is refused with `AuthzConfigError`: a row is keyed by provider name and path, and would act in every scope.
