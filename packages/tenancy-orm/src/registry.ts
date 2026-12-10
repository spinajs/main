import { DI } from '@spinajs/di';

import { TenantModels } from './tenant-models.js';
import type { TenantIsolation, TenantModelEntry } from './tenant-models.js';

export { nameOf } from './tenant-models.js';
export type { TenantIsolation, TenantModelEntry, TenantModelOptions } from './tenant-models.js';

const models = (): TenantModels => DI.resolve(TenantModels);

export const hasTenantModels = (): boolean => models().Any;
export const isTenantModel = (model: unknown): boolean => models().has(model);
export const tenantModelOf = (model: unknown): TenantModelEntry | undefined => models().of(model);
export const isolationOfModel = (model: unknown): TenantIsolation | undefined => models().isolationOf(model);
export const tenantTableOf = (table: string): { readonly model: object; readonly entry: TenantModelEntry } | undefined => models().ofTable(table);
export const tenantModelOfTable = (table: string): TenantModelEntry | undefined => models().ofTable(table)?.entry;
export const tenantModels = (): TenantModelEntry[] => models().all();
export const rlsModels = (): object[] => models().rlsModels();
