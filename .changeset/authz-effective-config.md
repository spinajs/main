---
"@spinajs/authz": minor
"@spinajs/authz-http": major
"@spinajs/authz-orm": patch
"@spinajs/configuration-http": major
"@spinajs/users-http": major
---

`decisionFields()` of `@spinajs/authz-http` no longer takes the `authz` configuration section: call `decisionFields(this.Domains, decision, domain)` with the injected `AuthzDomains`.

**Breaking:** the first argument of `decisionFields()` and the `authz` option of `answerClientChecks()` are removed. The protected property `Authz` is gone from `AccessPolicy`, `AccessController`, the field filters, the `Users` and `Profile` admin controllers and `ConfigurationController`. A subclass that read it calls `effectiveConfig(name)` of `DefaultAuthzDomains`, new in `@spinajs/authz`: the configuration the domain's service booted with, or before that boot the current one, merged over the domain's lineage.
