import './once.js';

export * from './api.js';
export * from './scope-attributes/index.js';
export * from './schema.js';
export * from './migrations/index.js';
export * from './plan/index.js';
export { AccessResource, Parent, Owner, Self, Relation, registerAccessResource } from './decorators.js';
export { reparent } from './ancestors/reparent.js';
export { entryOf, classesOf, registeredTypes, typesAbove, registerParentSource } from './registry.js';
export { ormToIR } from './ir.js';
export type { OrmIROptions } from './ir.js';
export { compileDomainPolicy } from './policy/compile.js';
export type { ResourceEntry, ParentEntry, ParentSource } from './registry.js';
export * from './ancestors/index.js';
export { OrmResourceAdapter } from './adapter.js';
// Registers AncestorObserver as a WriteObserver, before ColumnChangeObserver: the ancestors were kept at order 90, before the column changelog.
import './ancestors/middleware.js';
export { AncestorObserver } from './ancestors/middleware.js';
// Registers AccessGuardMiddleware as a QueryMiddleware.
import './guard/middleware.js';
export { AccessGuardMiddleware } from './guard/middleware.js';
export { guardMode } from './guard/env.js';
export { GuardConfinement } from './guard/confinement.js';
export type { Confinement } from './guard/confinement.js';
// Registers AuthzOrmContributor: the domain boot checks the resource connection.
export { AuthzOrmContributor, checkResourceConnections } from './contributor.js';
export * from './lists/index.js';
export type { AccessMarks } from './marker.js';
export * from './rls/index.js';
// `@spinajs/authz-orm/changelog`: registers DbChangeLog as the ChangeLog and the changelog migration.
export * from './changelog/index.js';
// Registers ColumnChangeObserver as a WriteObserver: the relation columns of access resources reach the changelog.
import './changelog/column-hook.js';
export { ColumnChangeObserver } from './changelog/column-hook.js';
// Registers SystemCaptureReadScope as the CaptureReadScope: the write capture's key select runs as SYSTEM.
import './capture-scope.js';
// Registers ResourceHistoryGuard (a WriteObserver) and PastModelResourceWriteGuard (a QueryMiddleware): under
// authz.orm.requireHistory a resource write no history can record is refused.
import './history-guard.js';
export { PastModelResourceWriteGuard, ResourceHistoryGuard, UnrecordedResourceWrite } from './history-guard.js';
// Registers AssertionWriteGuard as a PolicyWriteGuard; it judges nothing until authz.verify.guardAdminWrites is on.
import './verify/schema.js';
export { AssertionWriteGuard } from './verify/admin-write-guard.js';
export type { GuardVerifier } from './verify/admin-write-guard.js';
