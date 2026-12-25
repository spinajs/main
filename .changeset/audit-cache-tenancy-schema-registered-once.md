---
"@spinajs/audit": major
"@spinajs/audit-authn": major
"@spinajs/audit-fs": major
"@spinajs/audit-http": major
"@spinajs/audit-scheduler": major
"@spinajs/audit-workflow": major
"@spinajs/cache": major
"@spinajs/cache-http": major
"@spinajs/cache-orm": major
"@spinajs/cache-redis": major
"@spinajs/session-provider-db": major
"@spinajs/session-provider-dynamodb": major
"@spinajs/session-provider-redis": major
"@spinajs/teams": major
"@spinajs/teams-http": major
"@spinajs/tenancy": major
"@spinajs/tenancy-orm": major
---

These packages register their configuration schema once, when they are imported, and no longer again from a `Bootstrapper`. The classes that only did that are removed: `AuditConfigBootstrapper`, `AuditAuthnConfigBootstrapper`, `AuditFsConfigBootstrapper`, `AuditHttpConfigBootstrapper`, `AuditSchedulerConfigBootstrapper`, `AuditWorkflowConfigBootstrapper`, `CacheConfigBootstrapper`, `CacheHttpConfigBootstrapper`, `CacheOrmConfigBootstrapper`, `CacheRedisConfigBootstrapper`, `DbSessionStoreConfigBootstrapper`, `DynamoDbSessionProviderConfigBootstrapper`, `RedisSessionStoreConfigBootstrapper`, `TeamsConfigBootstrapper`, `TeamsHttpConfigBootstrapper`, `TenancyConfigBootstrapper`, `TenancyOrmConfigBootstrapper` and `TenancyMigrationsConfigBootstrapper`.

Migration: delete imports and `DI.unregister()` calls of the removed classes. A package imported before the configuration resolves needs nothing.
