export { Tenant, registerTenantModel } from './decorators.js';
export { TENANT_MODEL_DECLARED, TenantModels } from './tenant-models.js';
export type { TenantDeclaration } from './tenant-models.js';
export type { TenantIsolation, TenantModelEntry, TenantModelOptions } from './tenant-models.js';
// Registers the schema of tenancy.orm.
export { TENANCY_ORM_CONFIGURATION_SCHEMA, TENANCY_ORM_DEFAULTS } from './schema.js';
// Registers TenantScopeMiddleware as a QueryMiddleware.
export { TenantScopeMiddleware } from './middleware.js';
// Registers TenantConnectionRouter as the ConnectionRouter of the Orm and TenantPlacementMiddleware as a QueryMiddleware.
export { TenantConnectionRouter, TenantPlacementMiddleware, placementName, tenantRouter } from './placements.js';
export type { TenantPlacementConnection } from './placements.js';
// Reads the columns of schema-mode models once an Orm has resolved.
export { placedModels, refreshPlacedColumns, warmPlacedColumns } from './placed-columns.js';
// Registers TenantJoinMiddleware as a QueryMiddleware.
export { TenantJoinMiddleware } from './joins.js';
// Registers TenantInsertHook as a ModelHook of @spinajs/orm.
export { TenantInsertHook } from './insert-hook.js';
// Registers `.acrossTenants()` on select, update and delete builders.
export { TenantDeleteExtension, TenantSelectExtension, TenantUpdateExtension } from './across.js';
export type { SameQuery, TenantQueryContext, TenantQueryMethods } from './across.js';
export { carriesTenantSettings } from './transaction.js';
export { TENANT_ISOLATION_POLICY, TENANT_OPEN_POLICY, TENANT_RLS_SETTINGS, generateTenantRls, tenantRlsMigrationSource, tenantRlsStatements, tenantRlsTables } from './rls.js';
export type { TenantRlsOptions, TenantRlsOutput, TenantRlsTable } from './rls.js';
// Registers TenantSessionSettings as a ConnectionSessionSettings.
export { TenantSessionSettings, sendsTenantSettings } from './session.js';
// Registers the scope-change guard of T4 with @spinajs/tenancy.
export { stopTransactionScopeGuard } from './scope-guard.js';
export { TENANCY_CONNECTION, TENANTS_TABLE } from './connection.js';
export { TENANT_MODEL, TenantModel } from './models/TenantModel.js';
export { Tenants_2026_11_16_00_00_00 } from './migrations/Tenants_2026_11_16_00_00_00.js';
export { Tenants_2026_12_01_00_00_00 } from './migrations/Tenants_2026_12_01_00_00_00.js';
export { TenancyBridges_2026_12_03_00_00_00 } from './migrations/TenancyBridges_2026_12_03_00_00_00.js';
export type { LifecycleExport, LifecycleFailure, LifecycleOperation, LifecycleOperationKind, TenantLifecycleState, TenantSuspension } from './lifecycle/state.js';
export { LIFECYCLE_LEASE_MS } from './lifecycle/lease.js';
export { TenantLifecycle, TenantSeeder, TenantStateConflict } from './lifecycle/contracts.js';
export type { ExportReport, ExportedModel, ExportedPart, MigrationReport, TenantProvisionInput } from './lifecycle/contracts.js';
// Registers DefaultTenantLifecycle as the TenantLifecycle.
export { DefaultTenantLifecycle } from './lifecycle/lifecycle.js';
// Registers AmbientTenantSystemScope as the TenantSystemScope.
export { AmbientTenantSystemScope, TenantSystemScope, withSystemScope } from './lifecycle/system.js';
export { tenantDataPlan } from './lifecycle/walker.js';
export { EXPORT_FORMAT, tenantDataParts } from './lifecycle/export.js';
// Registers NoTenantLifecycleEvents as the TenantLifecycleEvents.
export { NoTenantLifecycleEvents, TenantLifecycleEvents, recordLifecycleEvent } from './lifecycle/events.js';
export type { TenantLifecycleAction, TenantLifecycleEvent } from './lifecycle/events.js';
export { lifecycleBridges } from './lifecycle/bridges.js';
export { TENANCY_BRIDGES_TABLE } from './connection.js';
// Registers the listeners that record this process's bridges when an Orm resolves and when a bridge registers.
export { knownBridges, recordProcessBridges } from './lifecycle/known-bridges.js';
// Registers the schema of tenancy.lifecycle and the bootstrapper that warns of a drain of 0 in production.
export { TENANCY_LIFECYCLE_CONFIGURATION_SCHEMA, TENANCY_LIFECYCLE_DEFAULTS, TenancyLifecycleBootstrapper, TenantDeletionStopped, lifecycleDrainMs } from './lifecycle/delete.js';
export type { TenantDataModel, TenantDataPlan } from './lifecycle/walker.js';
export type { LifecycleSteps, ProvisionPlan } from './lifecycle/lifecycle.js';
export { TenantDomainService } from './lifecycle/domains.js';
export { tenantSchemaOf } from './lifecycle/placement.js';
// Registers TenantPlacementMigrations as the ORM's PlacementMigrations, and the schema of tenancy.migrations.
export { TenantPlacementMigrations } from './lifecycle/tenant-migrations.js';
export { TENANCY_MIGRATIONS_CONFIGURATION_SCHEMA, TENANCY_MIGRATIONS_DEFAULTS, migrationSettings } from './lifecycle/pending.js';
export type { TenancyMigrationSettings } from './lifecycle/pending.js';
// Registers the listener that drops stale tenant connections when an Orm resolves.
export { followTenantChanges } from './lifecycle/follow.js';
// Registers SchemaTenantProvisioner as the TenantProvisioner.
export { DELETED_SCHEMA_MARK, SchemaTenantProvisioner, TENANT_SCHEMA_MARK, TenantProvisioner } from './lifecycle/provisioner.js';
export type { TenantSchemaDrop, TenantSchemaMark } from './lifecycle/provisioner.js';
export { canTransition, isTenantState, nextStates } from './state-machine.js';
export { TenantStateService } from './states.js';
export { TenantSettingsService } from './settings.js';
// Registers DbTenantRegistry as a TenantRegistry.
export { DbTenantRegistry } from './db-registry.js';
