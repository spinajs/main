import { AuthzConfigError, AuthzContributor } from '@spinajs/authz';
import type { AuthzContribution } from '@spinajs/authz';
import { classesOf, entryOf, registerParentSource, registeredTypes } from '@spinajs/authz-orm';
import type { ParentEntry } from '@spinajs/authz-orm';
import { DI, Injectable, Singleton } from '@spinajs/di';
import { extractModelDescriptor } from '@spinajs/orm';

import { TENANT_MODEL_DECLARED, TenantModels, nameOf } from '../tenant-models.js';
import { TENANT_TYPE } from './names.js';

type TenantLookup = (model: unknown) => { readonly isolation: string; readonly column: string } | undefined;

const schemaModeRefusal = (model: unknown, type: string): string =>
  `tenancy-orm: ${nameOf(model)} is a schema-mode tenant model and an @AccessResource${type === '' ? '' : `('${type}')`}; authz keeps one ancestor table for every tenant and cannot tell its rows from another tenant's rows with the same id. Keep it in row mode.`;

/**
 * The tenant column of a row-mode tenant model as its `tenant` parent; nothing for any other class. authz-orm asks it
 * only for `@AccessResource` classes, so a schema-mode tenant model it sees is refused in every process that imports
 * this entry, whenever the model's entry is first built.
 */
export function tenantParentOf(model: unknown, lookup: TenantLookup = (model) => DI.resolve(TenantModels).of(model)): readonly ParentEntry[] {
  const tenant = lookup(model);
  if (tenant === undefined) return [];
  if (tenant.isolation !== 'row') throw new AuthzConfigError(schemaModeRefusal(model, ''));
  if (tenant.column === '') return [];
  return [{ property: tenant.column, column: tenant.column, type: TENANT_TYPE, nullable: false }];
}

registerParentSource(tenantParentOf);
// authz-orm caches entries: one built before the class was declared would keep no tenant parent.
DI.on(TENANT_MODEL_DECLARED, () => registerParentSource(tenantParentOf));

/**
 * What the authz domain boot refuses, so that an app fails at the boot and not at its first query: a schema-mode tenant
 * model that is an `@AccessResource` (authz keeps one ancestor table for every tenant and ids repeat across tenant
 * schemas), and a tenant column declared as a `@Parent` of another type, which reading the entry reports.
 */
export function checkTenantResources(lookup: TenantLookup = (model) => DI.resolve(TenantModels).of(model)): void {
  for (const type of registeredTypes()) {
    for (const model of classesOf(type)) {
      const tenant = lookup(model);
      if (tenant === undefined) continue;
      if (tenant.isolation !== 'row') throw new AuthzConfigError(schemaModeRefusal(model, type));
      // Key first, as checkResourceKeys: entryOf throws for a model without a primary key, which must not fail the boot.
      if ((extractModelDescriptor(model)?.PrimaryKey ?? []).length === 0) continue;
      entryOf(model);
    }
  }
}

@Singleton()
@Injectable(AuthzContributor)
export class TenantResourceCheck extends AuthzContributor {
  public contribute(_domain: string): AuthzContribution {
    checkTenantResources();
    return {};
  }
}
